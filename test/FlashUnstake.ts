import {
    loadFixture,
} from "@nomicfoundation/hardhat-toolbox/network-helpers";
import { expect } from "chai";
import hre from "hardhat";
const { ethers, upgrades } = require("hardhat");
import { LiquidStakingPool, MATToken, StakingPool, StakingPoolFactory, FeeDistributionVault } from "../typechain-types";
import { bigint } from "hardhat/internal/core/params/argumentTypes";
const { mine } = require("@nomicfoundation/hardhat-network-helpers");

describe("LiquidStakingPool", function () {
    const MIN_LOCK_PERIOD_DAYS = 730;    // 2 years
    const MIN_VESTING_PERIOD_DAYS = 1095; // 3 years
    const BLOCKS_PER_DAY = 86400;        // 86400 / 3 for BNB Chain

    async function deployFixture() {
        const [owner, poolOwner1, poolOwner2, staker1, staker2, governance, ...otherAccounts] = await hre.ethers.getSigners();

        // config creation
        const MatchConfigFactory = await ethers.getContractFactory("MatchConfig");
        const config = (await MatchConfigFactory.deploy()) as MatchConfig;
        await config.waitForDeployment();

        const MATTokenFactory = await hre.ethers.getContractFactory("MATToken");
        const token = (await MATTokenFactory.deploy()) as MATToken;
        await token.waitForDeployment();

        const StakingPool = await ethers.getContractFactory("StakingPool");
        const beacon = await upgrades.deployBeacon(StakingPool);
        await beacon.waitForDeployment();

        const StakingPoolFactoryFactory = await hre.ethers.getContractFactory("StakingPoolFactory");
        const factory = (await StakingPoolFactoryFactory.deploy()) as StakingPoolFactory;
        await factory.waitForDeployment();

        await config.initialize(owner.address);
        await config.setToken(token.target);
        await config.setPoolFactory(factory.target);
        await token.initialize("MATToken", "MAT", owner.address, config.target);
        await factory.initialize(config.target, beacon.target);

        await token.transfer(poolOwner1.address, ethers.parseEther("2000000")); // 2M MAT
        await token.connect(poolOwner1).approve(factory.target, ethers.parseEther("1000000")); // 1M MAT

        const mintTx1 = await factory.connect(poolOwner1).mintPool(
            poolOwner1.address,
            "",
            MIN_LOCK_PERIOD_DAYS,
            MIN_VESTING_PERIOD_DAYS
        );
        const mintReceipt1 = await mintTx1.wait();
        const pool1Address = ethers.getAddress(
            "0x" + BigInt(mintReceipt1?.logs[4].data!).toString(16).padStart(40, '0')
        );
        const stakingPool1 = await ethers.getContractAt("StakingPool", pool1Address) as StakingPool;

        // Create second staking pool for migration tests
        await token.transfer(poolOwner2.address, ethers.parseEther("2000000")); // 2M MAT
        await token.connect(poolOwner2).approve(factory.target, ethers.parseEther("1000000")); // 1M MAT

        const mintTx2 = await factory.connect(poolOwner2).mintPool(
            poolOwner2.address,
            "",
            MIN_LOCK_PERIOD_DAYS,
            MIN_VESTING_PERIOD_DAYS
        );
        const mintReceipt2 = await mintTx2.wait();
        const pool2Address = ethers.getAddress(
            "0x" + BigInt(mintReceipt2?.logs[4].data!).toString(16).padStart(40, '0')
        );
        const stakingPool2 = await ethers.getContractAt("StakingPool", pool2Address) as StakingPool;

        const FeeDistributionVaultFactory = await hre.ethers.getContractFactory("FeeDistributionVault");
        const feeVault = (await upgrades.deployProxy(FeeDistributionVaultFactory, [owner.address])) as FeeDistributionVault;
        await feeVault.waitForDeployment();
        // initial beneficiaries
        await feeVault.setBeneficiaries(
            [owner.address, governance.address],
            [70, 30]  // 70% to owner, 30% to governance
        );

        // Deploy Liquid Staking Pool
        const LiquidStakingPoolFactory = await hre.ethers.getContractFactory("LiquidStakingPool");
        const liquidStakingPool = await upgrades.deployProxy(LiquidStakingPoolFactory, [
            await token.getAddress(),
            pool1Address,
            owner.address,
            governance.address,
            await feeVault.getAddress()
        ]) as LiquidStakingPool;

        // Transfer MAT to stakers for testing
        await token.transfer(staker1.address, ethers.parseEther("1000000")); // 1M MAT
        await token.transfer(staker2.address, ethers.parseEther("500000"));  // 500K MAT

        return {
            token,
            stakingPool1,
            stakingPool2,
            liquidStakingPool,
            feeVault,
            factory,
            owner,
            poolOwner1,
            poolOwner2,
            staker1,
            staker2,
            governance,
            otherAccounts
        };
    }

    describe("Initialization", function () {
        it("Should initialize with correct parameters", async function () {
            const {
                liquidStakingPool,
                token,
                stakingPool1,
                owner,
                governance,
                feeVault
            } = await loadFixture(deployFixture);

            expect(await liquidStakingPool.owner()).to.equal(owner.address);
            expect(await liquidStakingPool.matToken()).to.equal(await token.getAddress());
            expect(await liquidStakingPool.stakingPool()).to.equal(await stakingPool1.getAddress());
            expect(await liquidStakingPool.governance()).to.equal(governance.address);
            expect(await liquidStakingPool.feeVault()).to.equal(await feeVault.getAddress());
            expect(await liquidStakingPool.name()).to.equal("Staked MAT");
            expect(await liquidStakingPool.symbol()).to.equal("stMAT");
        });

        it("Should start with 1:1 exchange rate", async function () {
            const {liquidStakingPool} = await loadFixture(deployFixture);
            expect(await liquidStakingPool.getExchangeRate()).to.equal(ethers.parseEther("1"));
        });
    });
});