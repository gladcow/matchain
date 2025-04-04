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
        it("Should initialize with correct parameters", async function () {
            const { liquidStakingPool, token, stakingPool1, owner, feeVault } = await loadFixture(deployFixture);

            expect(await liquidStakingPool.owner()).to.equal(owner.address);
            expect(await liquidStakingPool.matToken()).to.equal(await token.getAddress());
            expect(await liquidStakingPool.stakingPool()).to.equal(await stakingPool1.getAddress());
            expect(await liquidStakingPool.feeVault()).to.equal(await feeVault.getAddress());
            expect(await liquidStakingPool.name()).to.equal("Staked MAT");
            expect(await liquidStakingPool.symbol()).to.equal("stMAT");
        });

        it("Should start with 1:1 exchange rate", async function () {
            const { liquidStakingPool } = await loadFixture(deployFixture);
            expect(await liquidStakingPool.getExchangeRate()).to.equal(ethers.parseEther("1"));
        });
    });

    describe("Staking Operations", function () {
        it("Should correctly stake MAT and mint stMAT at 1:1 initially", async function () {
            const { liquidStakingPool, token, staker1 } = await loadFixture(deployFixture);
            const stakeAmount = ethers.parseEther("100000");

            await token.connect(staker1).approve(liquidStakingPool, stakeAmount);
            await expect(liquidStakingPool.connect(staker1).stake(stakeAmount))
                .to.emit(liquidStakingPool, "Staked")
                .withArgs(staker1.address, stakeAmount, stakeAmount);

            expect(await liquidStakingPool.balanceOf(staker1.address)).to.equal(stakeAmount);
        });

        it("Should maintain correct exchange rate after rewards", async function () {
            const { liquidStakingPool, token, stakingPool1, staker1 } = await loadFixture(deployFixture);
            const stakeAmount = ethers.parseEther("100000");

            await token.connect(staker1).approve(liquidStakingPool, stakeAmount);
            await liquidStakingPool.connect(staker1).stake(stakeAmount);
            const initialBalance = await liquidStakingPool.getTotalMATBalance();

            await mine(100);
            await token.rewardDistribution();

            const totalMAT = await liquidStakingPool.getTotalMATBalance();
            const totalStMAT = await liquidStakingPool.totalSupply();
            const rewards = totalMAT - initialBalance;
            const feeRate = await liquidStakingPool.lspFee();
            const expectedFees = (rewards * feeRate) / BigInt(10000);
            const effectiveBalance = totalMAT - expectedFees;
            const expectedRate = (effectiveBalance * BigInt(1e18)) / totalStMAT;
            const actualRate = await liquidStakingPool.getExchangeRate();
            const difference = expectedRate > actualRate
                ? expectedRate - actualRate
                : actualRate - expectedRate;

            expect(difference).to.be.lt(BigInt(1e13)); // Allow very small difference (< 0.00001%)
        });

        it("Should mint correct stMAT amount based on exchange rate", async function () {
            const { liquidStakingPool, token, staker1, staker2 } = await loadFixture(deployFixture);

            // First stake at 1:1
            await token.connect(staker1).approve(liquidStakingPool, ethers.parseEther("100000"));
            await liquidStakingPool.connect(staker1).stake(ethers.parseEther("100000"));

            // Generate and distribute rewards
            await mine(300);
            await token.rewardDistribution();

            // Get exact exchange rate after rewards
            const currentRate = await liquidStakingPool.getExchangeRate();
            // console.log("Current exchange rate:", currentRate.toString());

            // Calculate expected stMAT amount precisely
            const depositAmount = ethers.parseEther("110000");
            const expectedStMAT = (depositAmount * BigInt(1e18)) / currentRate;
            // console.log("Expected stMAT:", expectedStMAT.toString());

            // Second stake
            await token.connect(staker2).approve(liquidStakingPool, depositAmount);
            await liquidStakingPool.connect(staker2).stake(depositAmount);

            // Verify received stMAT matches calculation
            const actualStMAT = await liquidStakingPool.balanceOf(staker2.address);
            // console.log("Actual stMAT:", actualStMAT.toString());

            expect(actualStMAT).to.equal(expectedStMAT);
        });
    });

    describe("Unstaking Operations", function () {
        it("Should correctly handle unstake requests", async function () {
            const { liquidStakingPool, token, staker1 } = await loadFixture(deployFixture);
            const stakeAmount = ethers.parseEther("100000");

            await token.connect(staker1).approve(liquidStakingPool, stakeAmount);
            await liquidStakingPool.connect(staker1).stake(stakeAmount);

            const unstakeAmount = ethers.parseEther("50000");
            await expect(liquidStakingPool.connect(staker1).requestUnstake(unstakeAmount))
                .to.emit(liquidStakingPool, "UnstakeRequested")
                .withArgs(staker1.address, unstakeAmount, unstakeAmount);

            const requests = await liquidStakingPool.getPendingUnstakes(staker1.address);
            expect(requests[0].stMATAmount).to.equal(unstakeAmount);
            expect(requests[0].matAtRequest).to.equal(unstakeAmount);
        });

        it("Should honor exchange rate at time of unstake request", async function () {
            const { liquidStakingPool, token, staker1 } = await loadFixture(deployFixture);

            await token.connect(staker1).approve(liquidStakingPool, ethers.parseEther("100000"));
            await liquidStakingPool.connect(staker1).stake(ethers.parseEther("100000"));

            await mine(300);
            await token.rewardDistribution();

            const rateAtUnstake = await liquidStakingPool.getExchangeRate();
            expect(rateAtUnstake).to.be.gt(ethers.parseEther("1"));

            await liquidStakingPool.connect(staker1).requestUnstake(ethers.parseEther("50000"));

            await mine(605000);

            const balanceBefore = await token.balanceOf(staker1.address);
            await liquidStakingPool.connect(staker1).claimUnstake();
            const balanceAfter = await token.balanceOf(staker1.address);

            const expectedMAT = (BigInt(ethers.parseEther("50000")) * rateAtUnstake) / BigInt(1e18);
            expect(balanceAfter - balanceBefore).to.equal(expectedMAT);
        });

        it("Should handle multiple unstake requests from same user correctly", async function () {
            const { liquidStakingPool, token, staker1 } = await loadFixture(deployFixture);
            const stakeAmount = ethers.parseEther("100000");

            await token.connect(staker1).approve(liquidStakingPool, stakeAmount);
            await liquidStakingPool.connect(staker1).stake(stakeAmount);

            // multiple unstake requests
            await liquidStakingPool.connect(staker1).requestUnstake(ethers.parseEther("30000"));
            await liquidStakingPool.connect(staker1).requestUnstake(ethers.parseEther("20000"));
            await liquidStakingPool.connect(staker1).requestUnstake(ethers.parseEther("10000"));

            const requests = await liquidStakingPool.getPendingUnstakes(staker1.address);
            expect(requests.length).to.equal(3);
            expect(requests[0].stMATAmount).to.equal(ethers.parseEther("30000"));
            expect(requests[1].stMATAmount).to.equal(ethers.parseEther("20000"));
            expect(requests[2].stMATAmount).to.equal(ethers.parseEther("10000"));

            // pass the unbonding period
            await mine(605000);

            // claiming all unstakes
            const balanceBefore = await token.balanceOf(staker1.address);
            await liquidStakingPool.connect(staker1).claimUnstake();
            const balanceAfter = await token.balanceOf(staker1.address);

            // here it should receive all unstaked amounts
            expect(balanceAfter - balanceBefore).to.equal(ethers.parseEther("60000"));
            // and should have no remaining requests
            const remainingRequests = await liquidStakingPool.getPendingUnstakes(staker1.address);
            expect(remainingRequests.length).to.equal(0);
        });

        it("Should fail when trying to unstake more than balance", async function () {
            const { liquidStakingPool, token, staker1 } = await loadFixture(deployFixture);
            const stakeAmount = ethers.parseEther("100000");

            await token.connect(staker1).approve(liquidStakingPool, stakeAmount);
            await liquidStakingPool.connect(staker1).stake(stakeAmount);

            // trying to unstake more than staked
            await expect(liquidStakingPool.connect(staker1)
                .requestUnstake(ethers.parseEther("150000")))
                .to.be.revertedWithCustomError(liquidStakingPool, "InsufficientAmount");
        });

        it("Should handle unstaking entire supply correctly", async function () {
            const { liquidStakingPool, token, staker1 } = await loadFixture(deployFixture);
            const stakeAmount = ethers.parseEther("100000");
            await token.connect(staker1).approve(liquidStakingPool, stakeAmount);
            await liquidStakingPool.connect(staker1).stake(stakeAmount);
            // unstake the entire balance
            const stMATBalance = await liquidStakingPool.balanceOf(staker1.address);
            await liquidStakingPool.connect(staker1).requestUnstake(stMATBalance);
            expect(await liquidStakingPool.totalSupply()).to.equal(0);
            await mine(605000);
            await liquidStakingPool.connect(staker1).claimUnstake();
            // expect(await liquidStakingPool.totalStakedMAT()).to.equal(0);
            expect(await liquidStakingPool.totalSupply()).to.equal(0);
            expect(await liquidStakingPool.balanceOf(staker1.address)).to.equal(0);
        });
        it("Should successfully unstake full balance after rewards distribution", async function () {
            const { liquidStakingPool, token, staker1 } = await loadFixture(deployFixture);

            const initialMatBalance = await token.balanceOf(staker1.address);
            // console.log("Initial MAT balance:", ethers.formatEther(initialMatBalance));

            const stakeAmount = ethers.parseEther("1000000");
            await token.connect(staker1).approve(liquidStakingPool, stakeAmount);
            await liquidStakingPool.connect(staker1).stake(stakeAmount);

            const stakedStMatBalance = await liquidStakingPool.balanceOf(staker1.address);
            expect(stakedStMatBalance).to.equal(stakeAmount);
            // console.log("Staked stMAT balance:", ethers.formatEther(stakedStMatBalance));

            await mine(300);
            await token.rewardDistribution();

            const getExchangeRate = await liquidStakingPool.getExchangeRate();
            // console.log("Exchange rate after rewards:", getExchangeRate.toString());

            const matAmount = (stakedStMatBalance * getExchangeRate) / BigInt(1e18);
            // console.log("Expected MAT return with rewards:", ethers.formatEther(matAmount));

            await liquidStakingPool.connect(staker1).requestUnstake(stakedStMatBalance);

            expect(await liquidStakingPool.balanceOf(staker1.address)).to.equal(0);
            // console.log("Remaining stMAT balance after unstake request:",
            //     ethers.formatEther(await liquidStakingPool.balanceOf(staker1.address)));

            await mine(605000);

            const beforeClaimBalance = await token.balanceOf(staker1.address);

            // unstake
            await liquidStakingPool.connect(staker1).claimUnstake();

            const afterClaimBalance = await token.balanceOf(staker1.address);
            const actualMatReturned = afterClaimBalance - beforeClaimBalance;
            // console.log("Actual MAT returned:", ethers.formatEther(actualMatReturned));

            // claimed amount matches expected amount
            expect(actualMatReturned).to.equal(matAmount);

            // no remaining unstake requests
            const pendingUnstakes = await liquidStakingPool.getPendingUnstakes(staker1.address);
            expect(pendingUnstakes.length).to.equal(0);

            // final balances should be initial + rewards
            const finalMatBalance = await token.balanceOf(staker1.address);
            expect(finalMatBalance).to.be.gt(initialMatBalance);

            expect(await liquidStakingPool.totalSupply()).to.equal(0);
        });
    });

    describe("Token Operations", function () {
        it("Should handle stMAT transfers during unstaking period", async function () {
            const { liquidStakingPool, token, stakingPool1, staker1, staker2 } = await loadFixture(deployFixture);

            const initialBalance = await token.balanceOf(staker1.address);
            const stakeAmount = ethers.parseEther("100000");

            await token.connect(staker1).approve(liquidStakingPool, stakeAmount);
            await liquidStakingPool.connect(staker1).stake(stakeAmount);

            await mine(300);
            await token.rewardDistribution();

            const unstakeStMATAmount = ethers.parseEther("40000");
            const currentExchangeRate = await liquidStakingPool.getExchangeRate();
            const expectedMATReturn = (unstakeStMATAmount * currentExchangeRate) / BigInt(1e18);

            await liquidStakingPool.connect(staker1).requestUnstake(unstakeStMATAmount);

            await mine(605000);
            await liquidStakingPool.connect(staker1).claimUnstake();

            const finalMATBalance = await token.balanceOf(staker1.address);
            const finalStMATBalance = await liquidStakingPool.balanceOf(staker1.address);

            // Expected MAT: Original unstaked balance (900k) + unstaked amount with rewards (~40k)
            const expectedMAT = (initialBalance - stakeAmount) + expectedMATReturn;

            expect(finalMATBalance).to.equal(expectedMAT);
            expect(finalStMATBalance).to.equal(ethers.parseEther("60000")); // Remaining stMAT
        });
        it("Should correctly handle multiple users staking and unstaking at different times", async function () {
            const { liquidStakingPool, token, staker1, staker2, owner, stakingPool1 } = await loadFixture(deployFixture);
            // First user stakes
            const stakeAmount1 = ethers.parseEther("100000");
            await token.connect(staker1).approve(liquidStakingPool, stakeAmount1);
            await liquidStakingPool.connect(staker1).stake(stakeAmount1);
            await mine(300);
            await token.rewardDistribution();
            const rate1 = await liquidStakingPool.getExchangeRate();
            // Second user stakes
            const stakeAmount2 = ethers.parseEther("50000");
            await token.connect(staker2).approve(liquidStakingPool, stakeAmount2);
            await liquidStakingPool.connect(staker2).stake(stakeAmount2);
            await mine(300);
            await token.rewardDistribution();
            const rate2 = await liquidStakingPool.getExchangeRate();
            // First user unstakes partial
            const unstakeAmount1 = ethers.parseEther("50000");
            await liquidStakingPool.connect(staker1).requestUnstake(unstakeAmount1);
            await mine(300);
            await token.rewardDistribution();
            const rate3 = await liquidStakingPool.getExchangeRate();
            // Second user unstakes all
            const staker2Balance = await liquidStakingPool.balanceOf(staker2.address);
            await liquidStakingPool.connect(staker2).requestUnstake(staker2Balance);
            await mine(605000);
            await liquidStakingPool.connect(staker1).claimUnstake();
            await liquidStakingPool.connect(staker2).claimUnstake();
            const expectedReturn1 = (unstakeAmount1 * rate2) / BigInt(1e18);
            const expectedReturn2 = (staker2Balance * rate3) / BigInt(1e18);
            const staker1Return = await token.balanceOf(staker1.address) - (BigInt(1e18) * BigInt(900000));
            const staker2Return = await token.balanceOf(staker2.address) - (BigInt(1e18) * BigInt(450000));
            expect(staker1Return).to.equal(expectedReturn1);
            expect(staker2Return).to.equal(expectedReturn2);
        });
    });

    describe("Pool Migration", function () {
        it("Should initiate migration correctly", async function () {
            const { liquidStakingPool, token, stakingPool1, stakingPool2, staker1 } = await loadFixture(deployFixture);

            const stakeAmount = ethers.parseEther("100000");
            await token.connect(staker1).approve(liquidStakingPool, stakeAmount);
            await liquidStakingPool.connect(staker1).stake(stakeAmount);

            await expect(liquidStakingPool.changeStakingPool(await stakingPool2.getAddress()))
                .to.emit(liquidStakingPool, "MigrationStarted")
                .withArgs(
                    await stakingPool1.getAddress(),
                    await stakingPool2.getAddress(),
                    stakeAmount
                );

            const migration = await liquidStakingPool.pendingMigration();
            expect(migration.newPool).to.equal(await stakingPool2.getAddress());
            expect(migration.amount).to.equal(stakeAmount);
        });

        it("Should prevent new stakes during migration", async function () {
            const { liquidStakingPool, token, stakingPool2, staker1, staker2 } = await loadFixture(deployFixture);

            // Initial stake
            await token.connect(staker1).approve(liquidStakingPool, ethers.parseEther("100000"));
            await liquidStakingPool.connect(staker1).stake(ethers.parseEther("100000"));

            // Start migration
            await liquidStakingPool.changeStakingPool(await stakingPool2.getAddress());

            // Try to stake during migration
            await token.connect(staker2).approve(liquidStakingPool, ethers.parseEther("100000"));
            await expect(liquidStakingPool.connect(staker2).stake(ethers.parseEther("100000")))
                .to.be.revertedWithCustomError(liquidStakingPool, "StakingPaused");

            // Complete migration
            await mine(605000);
            await liquidStakingPool.completeMigration();

            // Should be able to stake after migration
            await expect(liquidStakingPool.connect(staker2).stake(ethers.parseEther("100000")))
                .to.not.be.reverted;
        });

        it("Should handle unstake requests during migration", async function () {
            const { liquidStakingPool, token, stakingPool2, staker1 } = await loadFixture(deployFixture);

            // Initial stake
            await token.connect(staker1).approve(liquidStakingPool, ethers.parseEther("100000"));
            await liquidStakingPool.connect(staker1).stake(ethers.parseEther("100000"));

            // Request unstake
            await liquidStakingPool.connect(staker1).requestUnstake(ethers.parseEther("50000"));

            // Start migration
            await liquidStakingPool.changeStakingPool(await stakingPool2.getAddress());

            // Complete unbonding
            await mine(605000);

            // Should be able to claim unstake
            await expect(liquidStakingPool.connect(staker1).claimUnstake())
                .to.not.be.reverted;

            // Complete migration
            await expect(liquidStakingPool.completeMigration())
                .to.not.be.reverted;
        });

        it("Should maintain correct exchange rate through migration", async function () {
            const { liquidStakingPool, token, stakingPool2, staker1, staker2 } = await loadFixture(deployFixture);

            await token.connect(staker1).approve(liquidStakingPool, ethers.parseEther("100000"));
            await liquidStakingPool.connect(staker1).stake(ethers.parseEther("100000"));

            await mine(300);
            await token.rewardDistribution();

            const rateBefore = await liquidStakingPool.getExchangeRate();
            expect(rateBefore).to.be.gt(ethers.parseEther("1"));

            await liquidStakingPool.changeStakingPool(await stakingPool2.getAddress());
            await mine(605000);
            await liquidStakingPool.completeMigration();

            const rateAfter = await liquidStakingPool.getExchangeRate();
            expect(rateAfter).to.equal(rateBefore);

            await token.connect(staker2).approve(liquidStakingPool, ethers.parseEther("110000"));
            await liquidStakingPool.connect(staker2).stake(ethers.parseEther("110000"));

            const expectedStMAT = (BigInt(ethers.parseEther("110000")) * BigInt(1e18)) / rateAfter;
            expect(await liquidStakingPool.balanceOf(staker2.address)).to.equal(expectedStMAT);
        });
        it("Should not allow non-owner to initiate or complete migration", async function () {
            const { liquidStakingPool, stakingPool2, staker1 } = await loadFixture(deployFixture);

            await expect(
                liquidStakingPool.connect(staker1).changeStakingPool(await stakingPool2.getAddress())
            ).to.be.revertedWithCustomError(liquidStakingPool, "OwnableUnauthorizedAccount");

            await expect(
                liquidStakingPool.connect(staker1).completeMigration()
            ).to.be.revertedWithCustomError(liquidStakingPool, "OwnableUnauthorizedAccount");
        });
        it("Should prevent completing migration before unbonding period", async function () {
            const { liquidStakingPool, token, stakingPool2, staker1 } = await loadFixture(deployFixture);
            await token.connect(staker1).approve(liquidStakingPool, ethers.parseEther("100000"));
            await liquidStakingPool.connect(staker1).stake(ethers.parseEther("100000"));
            // starting the migration
            await liquidStakingPool.changeStakingPool(await stakingPool2.getAddress());
            // ensure that we have a pending migration
            const migration = await liquidStakingPool.pendingMigration();
            expect(migration.amount).to.be.gt(0);
            // now attempt to complete immediately
            await expect(liquidStakingPool.completeMigration())
                .to.be.revertedWithCustomError(liquidStakingPool, "UnbondingNotComplete");
            // mine blocks but not enough
            await mine(500);
            await expect(liquidStakingPool.completeMigration())
                .to.be.revertedWithCustomError(liquidStakingPool, "UnbondingNotComplete");
        });

        it("Should revert completeMigration if no migration is pending", async function () {
            const { liquidStakingPool } = await loadFixture(deployFixture);
            await expect(liquidStakingPool.completeMigration())
                .to.be.revertedWithCustomError(liquidStakingPool, "NoMigrationPending");
        });

        it("Should handle zero stake migration correctly", async function () {
            const { liquidStakingPool, stakingPool2 } = await loadFixture(deployFixture);
            // Should immediately change pool without migration when no stake exists
            await expect(liquidStakingPool.changeStakingPool(await stakingPool2.getAddress()))
                .to.emit(liquidStakingPool, "PoolChanged")
                .withArgs(await liquidStakingPool.stakingPool(), await stakingPool2.getAddress());
            // Verify immediate pool change
            expect(await liquidStakingPool.stakingPool()).to.equal(await stakingPool2.getAddress());
            // Verify no pending migration
            const migration = await liquidStakingPool.pendingMigration();
            expect(migration.amount).to.equal(0);
        });
        it("Should prevent starting a new migration during ongoing migration", async function () {
            const { liquidStakingPool, token, stakingPool1, stakingPool2, poolOwner2, staker1, owner } = await loadFixture(deployFixture);            
            const stakeAmount = ethers.parseEther("1000000");
            await token.connect(staker1).approve(liquidStakingPool, stakeAmount);
            await liquidStakingPool.connect(staker1).stake(stakeAmount);            
            await liquidStakingPool.connect(owner).changeStakingPool(await stakingPool2.getAddress());
            await expect(
              liquidStakingPool.connect(owner).changeStakingPool(await stakingPool1.getAddress())
            ).to.be.revertedWithCustomError(liquidStakingPool, "MigrationInProgress");
            await mine(605000);
            await liquidStakingPool.connect(owner).completeMigration();

            await expect(
              liquidStakingPool.connect(owner).changeStakingPool(await stakingPool1.getAddress())
            ).to.not.be.reverted;
        });
    });

    describe("Fee Mechanisms", function () {
        it("Should initialize with correct default fee rate", async function () {
            const { liquidStakingPool } = await loadFixture(deployFixture);
            expect(await liquidStakingPool.lspFee()).to.equal(1000); // 10%
        });

        it("Should collect fees on rewards", async function () {
            const { liquidStakingPool, token, staker1 } = await loadFixture(deployFixture);
            const stakeAmount = ethers.parseEther("1000000");
            await token.connect(staker1).approve(liquidStakingPool, stakeAmount);
            await liquidStakingPool.connect(staker1).stake(stakeAmount);
            expect(await liquidStakingPool.accumulatedFees()).to.equal(0);

            await mine(1000);
            await token.rewardDistribution();
            await liquidStakingPool.exchangeRate();
            const fees = await liquidStakingPool.accumulatedFees();
            expect(fees).to.be.gt(0);
            const totalStake = await liquidStakingPool.getTotalMATBalance();
            const rewardsGenerated = totalStake - stakeAmount;
            const expectedFees = (rewardsGenerated * BigInt(1000)) / BigInt(10000); // 10% fee
            const feesDiff = expectedFees > fees ? expectedFees - fees : fees - expectedFees;
            expect(feesDiff).to.be.lt(ethers.parseEther("0.1")); // Tolerance for rounding
        });

        it("Should allow owner to change the fee rate", async function () {
            const { liquidStakingPool, token, staker1, owner } = await loadFixture(deployFixture);
            const stakeAmount = ethers.parseEther("1000000");
            await token.connect(staker1).approve(liquidStakingPool, stakeAmount);
            await liquidStakingPool.connect(staker1).stake(stakeAmount);

            const newFee = 1500;
            await expect(liquidStakingPool.connect(owner).setLSPFee(newFee))
                .to.emit(liquidStakingPool, "LSPFeeChanged")
                .withArgs(1000, newFee);

            expect(await liquidStakingPool.lspFee()).to.equal(newFee);

            await mine(1000);
            await token.rewardDistribution();

            await liquidStakingPool.exchangeRate();

            // check if fees match new rate
            const fees = await liquidStakingPool.accumulatedFees();
            expect(fees).to.be.gt(0);

            await expect(liquidStakingPool.connect(owner).setLSPFee(2500))
                .to.be.revertedWithCustomError(liquidStakingPool, "FeeExceedsMaximum");
            await expect(liquidStakingPool.connect(staker1).setLSPFee(1200))
                .to.be.revertedWithCustomError(liquidStakingPool, "OwnableUnauthorizedAccount");
        });

        it("Should collect fees with each exchange rate calculation", async function () {
            const { liquidStakingPool, token, staker1 } = await loadFixture(deployFixture);

            const stakeAmount = ethers.parseEther("1000000");
            await token.connect(staker1).approve(liquidStakingPool, stakeAmount);
            await liquidStakingPool.connect(staker1).stake(stakeAmount);

            await mine(500);
            await token.rewardDistribution();

            await liquidStakingPool.exchangeRate();
            const firstFeeCollection = await liquidStakingPool.accumulatedFees();
            expect(firstFeeCollection).to.be.gt(0);

            // second batch of rewards
            await mine(500);
            await token.rewardDistribution();

            await liquidStakingPool.exchangeRate();
            const secondFeeCollection = await liquidStakingPool.accumulatedFees();

            // fees should have increased
            expect(secondFeeCollection).to.be.gt(firstFeeCollection);
        });

        it("Should account for fees in exchange rate calculation", async function () {
            const { liquidStakingPool, token, staker1, staker2 } = await loadFixture(deployFixture);

            await liquidStakingPool.setLSPFee(2000); // 20%

            const stakeAmount = ethers.parseEther("1000000");
            await token.connect(staker1).approve(liquidStakingPool, stakeAmount);
            await liquidStakingPool.connect(staker1).stake(stakeAmount);

            await mine(2000);
            await token.rewardDistribution();

            const totalBalance = await liquidStakingPool.getTotalMATBalance();

            const viewRateBefore = await liquidStakingPool.getExchangeRate();

            await liquidStakingPool.exchangeRate();

            const viewRateAfter = await liquidStakingPool.getExchangeRate();

            // fees should now be collected, so verifying if they affected the exchange rate
            const fees = await liquidStakingPool.accumulatedFees();
            expect(fees).to.be.gt(0);

            // expected rate based on effective balance (after fees)
            const totalSupply = await liquidStakingPool.totalSupply();
            const effectiveBalance = totalBalance - fees;
            const expectedRate = (effectiveBalance * BigInt(1e18)) / totalSupply;
            // Exchange rate should properly account for fees
            expect(viewRateAfter).to.be.approximately(expectedRate, 100); // Allow small rounding error

            // staking with the fee-adjusted rate
            const secondStakeAmount = ethers.parseEther("500000");
            await token.connect(staker2).approve(liquidStakingPool, secondStakeAmount);
            await liquidStakingPool.connect(staker2).stake(secondStakeAmount);

            // The new staker should receive tokens based on the fee-adjusted rate
            const expectedStMAT = (secondStakeAmount * BigInt(1e18)) / viewRateAfter;
            const actualStMAT = await liquidStakingPool.balanceOf(staker2.address);

            // Allow for minor gas fee differences and rounding
            const difference = expectedStMAT > actualStMAT
                ? expectedStMAT - actualStMAT
                : actualStMAT - expectedStMAT;

            expect(difference).to.be.lt(ethers.parseEther("0.01"));
        });

        it("Should allow owner to withdraw accumulated fees to the vault", async function () {
            const { liquidStakingPool, token, staker1, owner, feeVault } = await loadFixture(deployFixture);

            const stakeAmount = ethers.parseEther("1000000");
            await token.connect(staker1).approve(liquidStakingPool, stakeAmount);
            await liquidStakingPool.connect(staker1).stake(stakeAmount);

            await mine(1000);
            await token.rewardDistribution();

            await liquidStakingPool.exchangeRate();

            await token.transfer(liquidStakingPool.target, ethers.parseEther("10"));

            const initialVaultBalance = await token.balanceOf(await feeVault.getAddress());
            const accumulatedFees = await liquidStakingPool.accumulatedFees();

            await expect(liquidStakingPool.connect(owner).withdrawAccumulatedFees(accumulatedFees))
                .to.emit(liquidStakingPool, "FeesWithdrawn")
                .withArgs(feeVault, accumulatedFees);

            const newVaultBalance = await token.balanceOf(await feeVault.getAddress());
            expect(newVaultBalance).to.equal(initialVaultBalance + accumulatedFees);
        });
        it("Should allow partial fee withdrawal", async function () {
            const { liquidStakingPool, token, staker1, owner, feeVault } = await loadFixture(deployFixture);
            const stakeAmount = ethers.parseEther("1000000");
            await token.connect(staker1).approve(liquidStakingPool, stakeAmount);
            await liquidStakingPool.connect(staker1).stake(stakeAmount);

            // rewards
            await mine(3000);
            await token.rewardDistribution();
            // update fees through exchange rate calculation
            await liquidStakingPool.exchangeRate();
            const totalAccumulatedFees = await liquidStakingPool.accumulatedFees();
            expect(totalAccumulatedFees).to.be.gt(0);

            // the partial amount (40% of accumulated fees)
            const partialAmount = (totalAccumulatedFees * 40n) / 100n;
            // sending some liquid tokens to contract to enable immediate withdrawal - to escape unstake
            await token.transfer(liquidStakingPool.target, partialAmount);

            const initialVaultBalance = await token.balanceOf(await feeVault.getAddress());
            // withdrawing partially
            await expect(liquidStakingPool.connect(owner).withdrawAccumulatedFees(partialAmount))
                .to.emit(liquidStakingPool, "FeesWithdrawn")
                .withArgs(feeVault, partialAmount);
            // amount sent to vault
            const newVaultBalance = await token.balanceOf(await feeVault.getAddress());
            expect(newVaultBalance - initialVaultBalance).to.equal(partialAmount);
            // remaining accumulated fees
            const remainingFees = await liquidStakingPool.accumulatedFees();
            expect(remainingFees).to.equal(totalAccumulatedFees - partialAmount);
            // check if we can withdraw the remaining amount
            await token.transfer(liquidStakingPool.target, remainingFees);
            const beforeFinalWithdrawal = await token.balanceOf(await feeVault.getAddress());

            await liquidStakingPool.connect(owner).withdrawAccumulatedFees(remainingFees);

            const afterFinalWithdrawal = await token.balanceOf(await feeVault.getAddress());
            expect(afterFinalWithdrawal - beforeFinalWithdrawal).to.equal(remainingFees);
            // check if all fees have been successfully withdrawn
            expect(await liquidStakingPool.accumulatedFees()).to.equal(0);
        });

        it("Should handle fee collection even with small rewards", async function () {
            const { liquidStakingPool, token, staker1 } = await loadFixture(deployFixture);
            const stakeAmount = ethers.parseEther("1000");
            await token.connect(staker1).approve(liquidStakingPool, stakeAmount);
            await liquidStakingPool.connect(staker1).stake(stakeAmount);
            // small rewards
            await mine(10);
            await token.rewardDistribution();
            // force fee collection
            await liquidStakingPool.exchangeRate();
            // fees may be collected even if very small
            const fees = await liquidStakingPool.accumulatedFees();
            // generate more rewards incrementally
            for (let i = 0; i < 5; i++) {
                await mine(10);
                await token.rewardDistribution();
                await liquidStakingPool.exchangeRate();
            }
            // fees should increase
            const newFees = await liquidStakingPool.accumulatedFees();
            expect(newFees).to.be.gte(fees);
        });

        it("Should properly initiate fee withdrawal that requires unbonding", async function () {
            const { liquidStakingPool, token, staker1, owner, feeVault } = await loadFixture(deployFixture);
            const stakeAmount = ethers.parseEther("1000000");
            await token.connect(staker1).approve(liquidStakingPool, stakeAmount);
            await liquidStakingPool.connect(staker1).stake(stakeAmount);

            await mine(3000);
            await token.rewardDistribution();

            await liquidStakingPool.exchangeRate();
            const accumulatedFees = await liquidStakingPool.accumulatedFees();
            const userStMATBalance = await liquidStakingPool.balanceOf(staker1.address);
            const unstakeAmount = userStMATBalance - ethers.parseEther("10000"); // Keep some tokens staked
            await liquidStakingPool.connect(staker1).requestUnstake(unstakeAmount);

            const vaultBalanceBefore = await token.balanceOf(await feeVault.getAddress());

            // request fee withdrawal
            await liquidStakingPool.connect(owner).withdrawAccumulatedFees(accumulatedFees);
            let pendingWithdrawal = await liquidStakingPool.pendingFeeWithdrawal();

            if (pendingWithdrawal.amount > 0) {
                await mine(605000);
                await liquidStakingPool.connect(owner).completeFeeWithdrawal();
            }

            const vaultBalanceAfter = await token.balanceOf(await feeVault.getAddress());
            const feesWithdrawn = vaultBalanceAfter - vaultBalanceBefore;

            pendingWithdrawal = await liquidStakingPool.pendingFeeWithdrawal();

            expect(pendingWithdrawal.amount).to.equal(0);
            expect(await liquidStakingPool.accumulatedFees()).to.equal(0);
            expect(feesWithdrawn).to.equal(accumulatedFees);
        });

        it("Should maintain correct fee accounting throughout stake/unstake cycles", async function () {
            const { liquidStakingPool, token, staker1, staker2 } = await loadFixture(deployFixture);

            // first user stakes
            const stakeAmount1 = ethers.parseEther("100000"); // Reduced amount to prevent balance errors
            await token.connect(staker1).approve(liquidStakingPool, stakeAmount1);
            await liquidStakingPool.connect(staker1).stake(stakeAmount1);

            await mine(500);
            await token.rewardDistribution();

            // fee collection
            await liquidStakingPool.exchangeRate();

            // second user stakes
            const stakeAmount2 = ethers.parseEther("50000"); // Reduced amount
            await token.connect(staker2).approve(liquidStakingPool, stakeAmount2);
            await liquidStakingPool.connect(staker2).stake(stakeAmount2);

            // first batch of fees collected during second stake
            const firstFeeBatch = await liquidStakingPool.accumulatedFees();

            // first user unstakes half
            const halfBalance = (await liquidStakingPool.balanceOf(staker1.address)) / BigInt(2);
            await liquidStakingPool.connect(staker1).requestUnstake(halfBalance);

            // more rewards
            await mine(500);
            await token.rewardDistribution();

            // fee collection
            await liquidStakingPool.exchangeRate();

            // Second batch of fees collected
            const secondFeeBatch = await liquidStakingPool.accumulatedFees();

            await mine(605000);

            // both users claim their unstakes
            await liquidStakingPool.connect(staker1).claimUnstake();

            // Fees should remain after unstaking
            const finalFees = await liquidStakingPool.accumulatedFees();
            expect(finalFees).to.equal(secondFeeBatch);
        });
        it("Should preserve accumulated fees during pool migration", async function () {
            const { liquidStakingPool, token, stakingPool1, stakingPool2, staker1, owner, feeVault } = await loadFixture(deployFixture);

            const stakeAmount = ethers.parseEther("1000000");
            await token.connect(staker1).approve(liquidStakingPool, stakeAmount);
            await liquidStakingPool.connect(staker1).stake(stakeAmount);

            // Generate rewards
            await mine(3000);
            await token.rewardDistribution();

            // Collect fees
            await liquidStakingPool.exchangeRate();

            // Verify fee collection
            const accumulatedFeesBeforeMigration = await liquidStakingPool.accumulatedFees();
            expect(accumulatedFeesBeforeMigration).to.be.gt(0);

            // Initiate pool migration
            await liquidStakingPool.connect(owner).changeStakingPool(await stakingPool2.getAddress());

            // Verify fees remain during migration
            const feesAfterInitiatingMigration = await liquidStakingPool.accumulatedFees();
            expect(feesAfterInitiatingMigration).to.equal(accumulatedFeesBeforeMigration);

            await mine(605000);

            await liquidStakingPool.completeMigration();

            // Verify fees are preserved after migration
            const feesAfterMigration = await liquidStakingPool.accumulatedFees();
            expect(feesAfterMigration).to.equal(accumulatedFeesBeforeMigration);

            // Test fee withdrawal after migration
            const vaultBalanceBefore = await token.balanceOf(await feeVault.getAddress());

            await liquidStakingPool.connect(owner).withdrawAccumulatedFees(accumulatedFeesBeforeMigration);

            // Check if it's direct withdrawal or pending
            let pendingWithdrawal = await liquidStakingPool.pendingFeeWithdrawal();
            if (pendingWithdrawal.amount > 0) {
                await mine(605000);
                await liquidStakingPool.connect(owner).completeFeeWithdrawal();
            }

            // Verify fees were withdrawn correctly
            const vaultBalanceAfter = await token.balanceOf(await feeVault.getAddress());
            const withdrawnAmount = vaultBalanceAfter - vaultBalanceBefore;

            // Final check of accumulated fees
            const finalAccumulatedFees = await liquidStakingPool.accumulatedFees();

            // Fees should be withdrawn
            expect(finalAccumulatedFees).to.equal(0);
            expect(withdrawnAmount).to.equal(accumulatedFeesBeforeMigration);

            // Generate new rewards in new pool
            await mine(3000);
            await token.rewardDistribution();

            // Check fee collection in new pool
            await liquidStakingPool.exchangeRate();
            const newFees = await liquidStakingPool.accumulatedFees();

            // Should collect new fees
            expect(newFees).to.be.gt(0);
        });
        it("Should allow setting a new fee vault address", async function () {
            const { liquidStakingPool, token, owner } = await loadFixture(deployFixture);

            const FeeDistributionVaultFactory = await hre.ethers.getContractFactory("FeeDistributionVault");
            const newFeeVault = (await upgrades.deployProxy(FeeDistributionVaultFactory, [owner.address, await token.getAddress()])) as FeeDistributionVault;

            const oldFeeVaultAddress = await liquidStakingPool.feeVault();

            await expect(liquidStakingPool.connect(owner).setFeeVault(await newFeeVault.getAddress()))
                .to.emit(liquidStakingPool, "FeeVaultChanged")
                .withArgs(oldFeeVaultAddress, await newFeeVault.getAddress());

            expect(await liquidStakingPool.feeVault()).to.equal(await newFeeVault.getAddress());
        });
        it("Should protect flash pool and user funds when withdrawing fees", async function () {
            const { liquidStakingPool, token, staker1, owner, feeVault } = await loadFixture(deployFixture);
            // 1. add 50,000 MAT to flash pool
            const flashPoolAmount = ethers.parseEther("50000");
            await token.transfer(owner.address, flashPoolAmount);
            await token.connect(owner).approve(liquidStakingPool, flashPoolAmount);
            await liquidStakingPool.connect(owner).addToFlashPool(flashPoolAmount);
            const initialFlashPool = await liquidStakingPool.flashPool();
            expect(initialFlashPool).to.equal(flashPoolAmount);

            // 2. user stake tokens and generate rewards 
            const stakeAmount = ethers.parseEther("1000000");
            await token.connect(staker1).approve(liquidStakingPool, stakeAmount);
            await liquidStakingPool.connect(staker1).stake(stakeAmount);
            await mine(2000);
            await token.rewardDistribution();

            await liquidStakingPool.exchangeRate();
            const accumulatedFees = await liquidStakingPool.accumulatedFees();
            expect(accumulatedFees).to.be.gt(0);
            // console.log("Accumulated fees:", ethers.formatEther(accumulatedFees));

            // 3. make unstake request - this won't immediately transfer tokens to LSP
            // but will eventually result in funds that need to be protected
            const userStMATBalance = await liquidStakingPool.balanceOf(staker1.address);
            const unstakeAmount = userStMATBalance / BigInt(2); // Unstake half the tokens
            await liquidStakingPool.connect(staker1).requestUnstake(unstakeAmount);
            const vaultBalanceBefore = await token.balanceOf(feeVault);

            // 4. attempt to withdraw all fees
            // this should not touch flash pool balance or user funds so it should initiate an unbonding
            await liquidStakingPool.connect(owner).withdrawAccumulatedFees(accumulatedFees);
            const flashPoolAfter = await liquidStakingPool.flashPool();
            expect(flashPoolAfter).to.equal(initialFlashPool);

            const vaultBalanceAfter = await token.balanceOf(feeVault);
            const amountWithdrawn = vaultBalanceAfter - vaultBalanceBefore;
            // console.log("Amount withdrawn to vault:", ethers.formatEther(amountWithdrawn));

            // 5. check if the flash pool amount is preserved
            const contractBalance = await token.balanceOf(liquidStakingPool);
            if (amountWithdrawn > 0) {
                // should still have at least the flash pool amount
                expect(contractBalance).to.be.gte(flashPoolAfter);
                // should be limited by what's available after reserving flash pool
                expect(amountWithdrawn).to.be.lte(accumulatedFees);
            }
            const pendingWithdrawal = await liquidStakingPool.pendingFeeWithdrawal();
            if (pendingWithdrawal.amount > 0) {
                // console.log("Pending withdrawal amount:", ethers.formatEther(pendingWithdrawal.amount));
                expect(pendingWithdrawal.amount + amountWithdrawn).to.equal(accumulatedFees);
            } else if (amountWithdrawn > 0) {
                expect(amountWithdrawn).to.equal(accumulatedFees);
            }

            // 6. check flash unstaking still works after fee withdrawal attempt
            const matBalanceBefore = await token.balanceOf(staker1.address);
            const remainingStMAT = await liquidStakingPool.balanceOf(staker1.address);
            if (remainingStMAT > 0 && flashPoolAfter > 0) {
                const smallUnstakeAmount = remainingStMAT / BigInt(10); // just unstake a small amount to test
                await liquidStakingPool.connect(staker1).flashUnstake(smallUnstakeAmount);
                const matBalanceAfter = await token.balanceOf(staker1.address);
                // verify flash unstake worked correctly
                expect(matBalanceAfter).to.be.gt(matBalanceBefore);
                // verify flash pool decreased by the expected amount
                const flashPoolFinal = await liquidStakingPool.flashPool();
                const flashFee = await liquidStakingPool.flashUnstakeFee();
                const expectedFlashPoolDecrease = smallUnstakeAmount * (BigInt(10000) - flashFee) / BigInt(10000);
                const actualDecrease = flashPoolAfter - flashPoolFinal;
                const percentageDiff = Math.abs(Number(actualDecrease - expectedFlashPoolDecrease) / Number(expectedFlashPoolDecrease));
                // console.log("Flash pool decrease:", ethers.formatEther(actualDecrease));
                // console.log("Expected decrease:", ethers.formatEther(expectedFlashPoolDecrease));
                // console.log("Percentage difference:", percentageDiff * 100, "%");
                expect(percentageDiff).to.be.lt(0.001); // Less than 0.1% difference
            }

            // 7. check regular unstaking works after unbonding period
            await mine(605000);
            const balanceBeforeClaim = await token.balanceOf(staker1.address);
            const flashPoolBeforeClaim = await liquidStakingPool.flashPool();
            await liquidStakingPool.connect(staker1).claimUnstake();
            const balanceAfterClaim = await token.balanceOf(staker1.address);
            expect(balanceAfterClaim).to.be.gt(balanceBeforeClaim);
            // console.log("Unstaked tokens claimed:", ethers.formatEther(balanceAfterClaim - balanceBeforeClaim));
            // verify flash pool remained untouched during the regular unstake claim
            const flashPoolAfterClaim = await liquidStakingPool.flashPool();
            expect(flashPoolAfterClaim).to.equal(flashPoolBeforeClaim);
            // console.log("Flash pool before claim:", ethers.formatEther(flashPoolBeforeClaim));
            // console.log("Flash pool after claim:", ethers.formatEther(flashPoolAfterClaim));
        });
    });
});