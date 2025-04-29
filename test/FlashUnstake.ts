import {
    loadFixture,
} from "@nomicfoundation/hardhat-toolbox/network-helpers";
import { expect } from "chai";
import hre from "hardhat";
const { ethers, upgrades } = require("hardhat");
import { LiquidStakingPool, MATToken, StakingPool, StakingPoolFactory, FeeDistributionVault, MatchConfig } from "../typechain-types";
import { bigint } from "hardhat/internal/core/params/argumentTypes";
const { mine } = require("@nomicfoundation/hardhat-network-helpers");

describe("LiquidStakingPool", function () {
    const MIN_LOCK_PERIOD_DAYS = 730;    // 2 years
    const MIN_VESTING_PERIOD_DAYS = 1095; // 3 years
    const BLOCKS_PER_DAY = 86400;        // 86400 / 3 for BNB Chain

    async function deployFixture() {
        const [owner, poolOwner1, poolOwner2, staker1, staker2, ...otherAccounts] = await hre.ethers.getSigners();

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
        const feeVault = (await upgrades.deployProxy(FeeDistributionVaultFactory, [owner.address, token.target])) as FeeDistributionVault;
        await feeVault.waitForDeployment();
        // initial beneficiaries
        await feeVault.setBeneficiaries(
            [owner.address, otherAccounts[0].address],
            [70, 30]  // 70% to owner, 30% to other account
        );

        const LiquidStakingPoolFactory = await hre.ethers.getContractFactory("LiquidStakingPool");
        const liquidStakingPool = await upgrades.deployProxy(LiquidStakingPoolFactory, [
            await token.getAddress(),
            pool1Address,
            owner.address,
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
            otherAccounts
        };
    }

    describe("Initialization", function () {
        it("Should not have flash pool or flash fee by default", async function () {
            const { liquidStakingPool } = await loadFixture(deployFixture);
            expect(await liquidStakingPool.flashPool()).to.equal(0);
            expect(await liquidStakingPool.flashUnstakeFee()).to.equal(await liquidStakingPool.DEFAULT_FLASH_FEE());
        });
    });

    describe("Access", function () {
        it("Owner can set flash fee", async function () {
            const { liquidStakingPool, staker1 } = await loadFixture(deployFixture);
            const tx = await liquidStakingPool.setFlashUnstakeFee(2000);
            const r = await tx.wait();
            expect(r?.status).equal(1);
            expect(await liquidStakingPool.flashUnstakeFee()).to.equal(2000);
        });
        it("Only owner can set flash fee", async function () {
            const { liquidStakingPool, staker1 } = await loadFixture(deployFixture);
            await expect(liquidStakingPool.connect(staker1).setFlashUnstakeFee(1000))
                .to.be.revertedWithCustomError(liquidStakingPool, "OwnableUnauthorizedAccount");
        });
    });

    describe("Full workflow", function () {
        it("User can unstake immediately with flash unstake if flash pool is enough", async function () {
            const { liquidStakingPool, token, staker1 } = await loadFixture(deployFixture);
            const flashAmount = ethers.parseEther("50000");
            const stakeAmount = ethers.parseEther("100000");

            // prepare flash pool
            await token.approve(liquidStakingPool, flashAmount);
            await liquidStakingPool.addToFlashPool(flashAmount);

            await token.connect(staker1).approve(liquidStakingPool, stakeAmount);
            await liquidStakingPool.connect(staker1).stake(stakeAmount);

            const balanceBefore = await token.balanceOf(staker1.address);
            const flashFee = await liquidStakingPool.flashUnstakeFee();
            const unstakeAmount = ethers.parseEther("50000");
            await expect(liquidStakingPool.connect(staker1).flashUnstake(unstakeAmount))
                .to.emit(liquidStakingPool, "FlashUnstaked")
                .withArgs(staker1.address, unstakeAmount);
            const balanceAfter = await token.balanceOf(staker1.address);
            expect(balanceAfter).equal(balanceBefore + unstakeAmount * (BigInt(10000) - flashFee) / BigInt(10000));
        });

        it("User can't unstake immediately more than flash pool", async function () {
            const { liquidStakingPool, token, staker1 } = await loadFixture(deployFixture);
            const flashAmount = ethers.parseEther("10000");
            const stakeAmount = ethers.parseEther("100000");

            // prepare flash pool
            await token.approve(liquidStakingPool, flashAmount);
            await liquidStakingPool.addToFlashPool(flashAmount);

            await token.connect(staker1).approve(liquidStakingPool, stakeAmount);
            await liquidStakingPool.connect(staker1).stake(stakeAmount);

            const unstakeAmount = ethers.parseEther("50000");
            await expect(liquidStakingPool.connect(staker1).flashUnstake(unstakeAmount))
                .to.revertedWithCustomError(liquidStakingPool, "InsufficientFlashPool");
        });

        it("Flash pool is filled with amount equal to user stake after pending period", async function () {
            const { liquidStakingPool, token, staker1 } = await loadFixture(deployFixture);
            const flashAmount = ethers.parseEther("50000");
            const stakeAmount = ethers.parseEther("100000");

            // prepare flash pool
            await token.approve(liquidStakingPool, flashAmount);
            await liquidStakingPool.addToFlashPool(flashAmount);

            await token.connect(staker1).approve(liquidStakingPool, stakeAmount);
            await liquidStakingPool.connect(staker1).stake(stakeAmount);

            const poolBefore = await liquidStakingPool.flashPool();
            console.log("Pool before:\t\t", poolBefore);
            const flashFee = await liquidStakingPool.flashUnstakeFee();
            const unstakeAmount = ethers.parseEther("50000");
            await expect(liquidStakingPool.connect(staker1).flashUnstake(unstakeAmount))
                .to.emit(liquidStakingPool, "FlashUnstaked")
                .withArgs(staker1.address, unstakeAmount);
            const poolAfterUnstake = await liquidStakingPool.flashPool();
            console.log("Pool after unstake:\t", poolAfterUnstake);
            console.log("calculated:\t\t", unstakeAmount * (BigInt(10000) - flashFee) / BigInt(10000));
            expect(poolAfterUnstake).equal(poolBefore - unstakeAmount * (BigInt(10000) - flashFee) / BigInt(10000));
            await mine((await liquidStakingPool.UNBONDING_PERIOD()) + BigInt(600));
            expect(await liquidStakingPool.claimPendingFlashUnstake())
                .to.emit(liquidStakingPool, "Unstaked")
                .withArgs(await liquidStakingPool.owner(), unstakeAmount,  unstakeAmount);
            const poolAfterClaim = await liquidStakingPool.flashPool();
            console.log("Pool after claim:\t", poolAfterClaim);
            expect(poolAfterClaim).equal(poolAfterUnstake + unstakeAmount);
        });

    });
});