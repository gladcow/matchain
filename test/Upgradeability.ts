import { expect } from "chai";
import { ethers } from "hardhat";
import { upgrades } from "hardhat";
import {MATToken, StakingPoolFactory, PoolOwnership, StakingPool, MatchConfig} from "../typechain-types";
import { getContractAddress } from "@ethersproject/address";

describe("Upgradeability", function () {
    const lockPeriodDays = 730; // 2 years
    const vestingPeriodDays = 1095; // 3 years

    async function deployFixture() {
        const [owner, otherAccount] = await ethers.getSigners();

        // config creation
        const MatchConfigFactory = await ethers.getContractFactory("MatchConfig");
        const config = (await upgrades.deployProxy(MatchConfigFactory,
            [owner.address])
        ) as MatchConfig;

        const StakingPoolImpl = await ethers.getContractFactory("StakingPool");
        const beacon = await upgrades.deployBeacon(StakingPoolImpl);
        await beacon.waitForDeployment();

        const Token = await ethers.getContractFactory("MATToken");
        const instance = await upgrades.deployProxy(Token,
            ["Matchain", "MAT", owner.address, config.target]
        ) as MATToken;

        const StakingPoolFactoryFactory = await ethers.getContractFactory("StakingPoolFactory");
        const poolFactory = await StakingPoolFactoryFactory.deploy() as StakingPoolFactory;
        await poolFactory.waitForDeployment();
        await poolFactory.initialize(config.target, beacon.target);

        await config.setToken(instance.target);
        await config.setPoolFactory(poolFactory.target);

        return {
            token: instance,
            poolFactory,
            beacon,
            owner,
            otherAccount
        };
    }

    describe("Basic Upgradeability", function () {
        it("Should be deployed with proxy", async function () {
            const { token, poolFactory } = await deployFixture();

            const TokenV2 = await ethers.getContractFactory("MATToken");
            const upgraded = await upgrades.upgradeProxy(await token.getAddress(), TokenV2) as MATToken;

            const value = await upgraded.poolFactory();
            expect(value).to.equal(await poolFactory.getAddress());
        });

        it("Should preserve owner after upgrade", async function () {
            const { token, owner } = await deployFixture();

            const TokenV2 = await ethers.getContractFactory("MATToken");
            const upgraded = await upgrades.upgradeProxy(await token.getAddress(), TokenV2) as MATToken;

            expect(await upgraded.owner()).to.equal(owner.address);
        });

        it("Should preserve total supply after upgrade", async function () {
            const { token } = await deployFixture();

            const initialSupply = await token.totalSupply();

            const TokenV2 = await ethers.getContractFactory("MATToken");
            const upgraded = await upgrades.upgradeProxy(await token.getAddress(), TokenV2) as MATToken;

            expect(await upgraded.totalSupply()).to.equal(initialSupply);
        });
    });

    describe("Access Control", function () {
        it("Should allow owner to upgrade", async function () {
            const { token, owner } = await deployFixture();

            const TokenV2 = await ethers.getContractFactory("MATToken", owner);
            await expect(
                upgrades.upgradeProxy(await token.getAddress(), TokenV2)
            ).to.not.be.reverted;
        });

        it("Should not allow non-owner to upgrade", async function () {
            const { token, otherAccount } = await deployFixture();

            const TokenV2 = await ethers.getContractFactory("MATToken", otherAccount);
            await expect(
                upgrades.upgradeProxy(await token.getAddress(), TokenV2)
            ).to.be.reverted;
        });
    });

    describe("State Preservation", function () {
        it("Should preserve registered pools after upgrade", async function () {
            const { token, poolFactory, owner, otherAccount } = await deployFixture();

            const mintAmount = ethers.parseUnits("1000000", 18); // MIN_POOL_SELFSTAKE
            await token.connect(owner).transfer(await poolFactory.getAddress(), mintAmount);

            await poolFactory.connect(owner).mintPool(otherAccount.address, "", lockPeriodDays, vestingPeriodDays);
            const initialPoolsCount = await token.getPoolsCount();

            const TokenV2 = await ethers.getContractFactory("MATToken");
            const upgraded = await upgrades.upgradeProxy(await token.getAddress(), TokenV2) as MATToken;

            expect(await upgraded.getPoolsCount()).to.equal(initialPoolsCount);
        });

        it("Should preserve last reward distribution block after upgrade", async function () {
            const { token } = await deployFixture();

            const initialBlock = await token._lastRewardDistributionBlock();

            const TokenV2 = await ethers.getContractFactory("MATToken");
            const upgraded = await upgrades.upgradeProxy(await token.getAddress(), TokenV2) as MATToken;

            expect(await upgraded._lastRewardDistributionBlock()).to.equal(initialBlock);
        });

        it("Should maintain token balances after upgrade", async function () {
            const { token, owner, otherAccount } = await deployFixture();

            const transferAmount = ethers.parseUnits("1000", 18);
            await token.connect(owner).transfer(otherAccount.address, transferAmount);

            const initialBalance = await token.balanceOf(otherAccount.address);

            const TokenV2 = await ethers.getContractFactory("MATToken");
            const upgraded = await upgrades.upgradeProxy(await token.getAddress(), TokenV2) as MATToken;

            expect(await upgraded.balanceOf(otherAccount.address)).to.equal(initialBalance);
        });
    });

    describe("Functionality After Upgrade", function () {
        it("Should maintain reward distribution functionality after upgrade", async function () {
            const { token, poolFactory, owner, otherAccount } = await deployFixture();

            const mintAmount = ethers.parseUnits("1000000", 18); // MIN_POOL_SELFSTAKE
            await token.connect(owner).transfer(await poolFactory.getAddress(), mintAmount);

            await poolFactory.connect(owner).mintPool(otherAccount.address, "", lockPeriodDays, vestingPeriodDays);

            const TokenV2 = await ethers.getContractFactory("MATToken");
            const upgraded = await upgrades.upgradeProxy(await token.getAddress(), TokenV2) as MATToken;

            await ethers.provider.send("hardhat_mine", ["0x100"]); // Mine 256 blocks

            await expect(upgraded.rewardDistribution()).to.not.be.reverted;
        });

        it("Should maintain pool registration functionality after upgrade", async function () {
            const { token, poolFactory, owner } = await deployFixture();

            const TokenV2 = await ethers.getContractFactory("MATToken");
            const upgraded = await upgrades.upgradeProxy(await token.getAddress(), TokenV2) as MATToken;

            const initialPoolsCount = await upgraded.getPoolsCount();

            const mintAmount = ethers.parseUnits("1000000", 18); // MIN_POOL_SELFSTAKE
            await upgraded.connect(owner).transfer(await poolFactory.getAddress(), mintAmount);

            await expect(
                poolFactory.connect(owner).mintPool(owner.address, "", lockPeriodDays, vestingPeriodDays)
            ).to.not.be.reverted;

            expect(await upgraded.getPoolsCount()).to.equal(BigInt(initialPoolsCount) + BigInt(1));
        });
    });
});