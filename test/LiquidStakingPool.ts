import {
    loadFixture,
} from "@nomicfoundation/hardhat-toolbox/network-helpers";
import { expect } from "chai";
import hre from "hardhat";
const { ethers, upgrades } = require("hardhat");
import { LiquidStakingPool, MATToken, StakingPool, StakingPoolFactory } from "../typechain-types";
import { bigint } from "hardhat/internal/core/params/argumentTypes";
const { mine } = require("@nomicfoundation/hardhat-network-helpers");

describe("LiquidStakingPool", function () {
    const MIN_LOCK_PERIOD_DAYS = 730;    // 2 years
    const MIN_VESTING_PERIOD_DAYS = 1095; // 3 years
    const BLOCKS_PER_DAY = 86400;        // 86400 / 3 for BNB Chain

    async function deployFixture() {
        const [owner, poolOwner1, poolOwner2, staker1, staker2, governance, ...otherAccounts] = await hre.ethers.getSigners();

        const MATTokenFactory = await hre.ethers.getContractFactory("MATToken");
        const token = (await MATTokenFactory.deploy()) as MATToken;
        await token.waitForDeployment();

        const StakingPool = await ethers.getContractFactory("StakingPool");
        const beacon = await upgrades.deployBeacon(StakingPool);
        await beacon.waitForDeployment();

        const StakingPoolFactoryFactory = await hre.ethers.getContractFactory("StakingPoolFactory");
        const factory = (await StakingPoolFactoryFactory.deploy()) as StakingPoolFactory;
        await factory.waitForDeployment();

        await token.initialize("MATToken", "MAT", owner.address, await factory.getAddress());
        await factory.initialize(await token.getAddress(), await beacon.getAddress());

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

        // Deploy Liquid Staking Pool
        const LiquidStakingPoolFactory = await hre.ethers.getContractFactory("LiquidStakingPool");
        const liquidStakingPool = await upgrades.deployProxy(LiquidStakingPoolFactory, [
            await token.getAddress(),
            pool1Address,
            owner.address,
            governance.address  // dummy governance
        ]) as LiquidStakingPool;

        // Transfer MAT to stakers for testing
        await token.transfer(staker1.address, ethers.parseEther("1000000")); // 1M MAT
        await token.transfer(staker2.address, ethers.parseEther("500000"));  // 500K MAT

        return {
            token,
            stakingPool1,
            stakingPool2,
            liquidStakingPool,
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
            const { liquidStakingPool, token, stakingPool1, owner } = await loadFixture(deployFixture);

            expect(await liquidStakingPool.owner()).to.equal(owner.address);
            expect(await liquidStakingPool.matToken()).to.equal(await token.getAddress());
            expect(await liquidStakingPool.stakingPool()).to.equal(await stakingPool1.getAddress());
            expect(await liquidStakingPool.name()).to.equal("Staked MAT");
            expect(await liquidStakingPool.symbol()).to.equal("stMAT");
        });

        it("Should start with 1:1 exchange rate", async function () {
            const { liquidStakingPool } = await loadFixture(deployFixture);
            expect(await liquidStakingPool.getExchangeRateView()).to.equal(ethers.parseEther("1"));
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
            const actualRate = await liquidStakingPool.getExchangeRateView();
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
            const currentRate = await liquidStakingPool.getExchangeRateView();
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

            const rateAtUnstake = await liquidStakingPool.getExchangeRateView();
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

            const getExchangeRateView = await liquidStakingPool.getExchangeRateView();
            // console.log("Exchange rate after rewards:", getExchangeRateView.toString());

            const matAmount = (stakedStMatBalance * getExchangeRateView) / BigInt(1e18);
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
            const currentExchangeRate = await liquidStakingPool.getExchangeRateView();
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
            const rate1 = await liquidStakingPool.getExchangeRateView();
            // Second user stakes
            const stakeAmount2 = ethers.parseEther("50000");
            await token.connect(staker2).approve(liquidStakingPool, stakeAmount2);
            await liquidStakingPool.connect(staker2).stake(stakeAmount2);
            await mine(300);
            await token.rewardDistribution();
            const rate2 = await liquidStakingPool.getExchangeRateView();
            // First user unstakes partial
            const unstakeAmount1 = ethers.parseEther("50000");
            await liquidStakingPool.connect(staker1).requestUnstake(unstakeAmount1);
            await mine(300);
            await token.rewardDistribution();
            const rate3 = await liquidStakingPool.getExchangeRateView();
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

            const rateBefore = await liquidStakingPool.getExchangeRateView();
            expect(rateBefore).to.be.gt(ethers.parseEther("1"));

            await liquidStakingPool.changeStakingPool(await stakingPool2.getAddress());
            await mine(605000);
            await liquidStakingPool.completeMigration();

            const rateAfter = await liquidStakingPool.getExchangeRateView();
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
            ).to.be.revertedWithCustomError(liquidStakingPool, "GovernanceUnauthorizedAccount");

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
    });
    describe("Governance Operations", function () {
        it("Should initialize with correct governance address", async function () {
            const { liquidStakingPool, governance } = await loadFixture(deployFixture);
            expect(await liquidStakingPool.governance()).to.equal(governance.address);
        });

        it("Should allow owner to change governance address", async function () {
            const { liquidStakingPool, owner, staker1 } = await loadFixture(deployFixture);

            await expect(liquidStakingPool.connect(owner).setGovernance(staker1.address))
                .to.emit(liquidStakingPool, "GovernanceChanged")
                .withArgs(await liquidStakingPool.governance(), staker1.address);

            expect(await liquidStakingPool.governance()).to.equal(staker1.address);
        });

        it("Should not allow non-owner to change governance address", async function () {
            const { liquidStakingPool, staker1, staker2 } = await loadFixture(deployFixture);

            await expect(liquidStakingPool.connect(staker1).setGovernance(staker2.address))
                .to.be.revertedWithCustomError(liquidStakingPool, "OwnableUnauthorizedAccount")
                .withArgs(staker1.address);
        });

        it("Should allow governance to change staking pool", async function () {
            const { liquidStakingPool, governance, stakingPool2 } = await loadFixture(deployFixture);

            const oldPool = await liquidStakingPool.stakingPool();
            await expect(liquidStakingPool.connect(governance).changeStakingPool(await stakingPool2.getAddress()))
                .to.emit(liquidStakingPool, "PoolChanged")
                .withArgs(oldPool, await stakingPool2.getAddress());
        });

        it("Should allow owner to change staking pool", async function () {
            const { liquidStakingPool, owner, stakingPool2 } = await loadFixture(deployFixture);

            const oldPool = await liquidStakingPool.stakingPool();
            await expect(liquidStakingPool.connect(owner).changeStakingPool(await stakingPool2.getAddress()))
                .to.emit(liquidStakingPool, "PoolChanged")
                .withArgs(oldPool, await stakingPool2.getAddress());
        });

        it("Should not allow non-owner or non-governance to change staking pool", async function () {
            const { liquidStakingPool, staker1, stakingPool2 } = await loadFixture(deployFixture);

            await expect(liquidStakingPool.connect(staker1).changeStakingPool(stakingPool2.getAddress()))
                .to.be.revertedWithCustomError(liquidStakingPool, "GovernanceUnauthorizedAccount");
        });

        it("Should handle proper error messages for unauthorized migration operations", async function () {
            const { liquidStakingPool, stakingPool2, staker1 } = await loadFixture(deployFixture);

            await expect(
                liquidStakingPool.connect(staker1).changeStakingPool(await stakingPool2.getAddress())
            ).to.be.revertedWithCustomError(liquidStakingPool, "GovernanceUnauthorizedAccount");

            await expect(
                liquidStakingPool.connect(staker1).completeMigration()
            ).to.be.revertedWithCustomError(liquidStakingPool, "OwnableUnauthorizedAccount")
                .withArgs(staker1.address);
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

        it("Should allow governance to change the fee rate", async function () {
            const { liquidStakingPool, token, staker1, governance } = await loadFixture(deployFixture);
            const stakeAmount = ethers.parseEther("1000000");
            await token.connect(staker1).approve(liquidStakingPool, stakeAmount);
            await liquidStakingPool.connect(staker1).stake(stakeAmount);

            const newFee = 1500;
            await expect(liquidStakingPool.connect(governance).setLSPFee(newFee))
                .to.emit(liquidStakingPool, "LSPFeeChanged")
                .withArgs(1000, newFee);

            expect(await liquidStakingPool.lspFee()).to.equal(newFee);

            await mine(1000);
            await token.rewardDistribution();

            await liquidStakingPool.exchangeRate();

            // check if fees match new rate
            const fees = await liquidStakingPool.accumulatedFees();
            expect(fees).to.be.gt(0);

            await expect(liquidStakingPool.connect(governance).setLSPFee(2500))
                .to.be.revertedWithCustomError(liquidStakingPool, "FeeExceedsMaximum");
            await expect(liquidStakingPool.connect(staker1).setLSPFee(1200))
                .to.be.revertedWithCustomError(liquidStakingPool, "GovernanceUnauthorizedAccount");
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

            const viewRateBefore = await liquidStakingPool.getExchangeRateView();

            await liquidStakingPool.exchangeRate();

            const viewRateAfter = await liquidStakingPool.getExchangeRateView();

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

        it("Should allow governance to withdraw accumulated fees", async function () {
            const { liquidStakingPool, token, staker1, governance, owner } = await loadFixture(deployFixture);

            const stakeAmount = ethers.parseEther("1000000");
            await token.connect(staker1).approve(liquidStakingPool, stakeAmount);
            await liquidStakingPool.connect(staker1).stake(stakeAmount);

            await mine(1000);
            await token.rewardDistribution();

            await liquidStakingPool.exchangeRate();

            await token.transfer(liquidStakingPool.target, ethers.parseEther("10"));

            const recipient = owner.address;
            const initialRecipientBalance = await token.balanceOf(recipient);

            await expect(liquidStakingPool.connect(governance).withdrawAccumulatedFees(recipient))
                .to.emit(liquidStakingPool, "FeesWithdrawn");

            const newRecipientBalance = await token.balanceOf(recipient);
            expect(newRecipientBalance).to.be.gt(initialRecipientBalance);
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
            const { liquidStakingPool, token, staker1, governance, owner } = await loadFixture(deployFixture);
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

            const ownerBalanceBefore = await token.balanceOf(owner.address);
            // request fee withdrawal
            await liquidStakingPool.connect(governance).withdrawAccumulatedFees(owner.address);
            let pendingWithdrawal = await liquidStakingPool.pendingFeeWithdrawal();
            if (pendingWithdrawal.amount > 0) {
                await mine(605000); 
                const completeTx = await liquidStakingPool.connect(governance).completeFeeWithdrawal(owner.address);
                await completeTx.wait();
            } else {
                // no unbonding required
            }
            const ownerBalanceAfter = await token.balanceOf(owner.address);
            const feesWithdrawn = ownerBalanceAfter - ownerBalanceBefore;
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
            const { liquidStakingPool, token, stakingPool1, stakingPool2, staker1, governance, owner } = await loadFixture(deployFixture);
            // console.log(`Initial exchange rate: ${ethers.formatEther(await liquidStakingPool.getExchangeRateView())}`);
            // console.log(`Initial accumulated fees: ${ethers.formatEther(await liquidStakingPool.accumulatedFees())}`);
            // console.log(`Initial fee rate: ${await liquidStakingPool.lspFee()} basis points (${(await liquidStakingPool.lspFee()) / BigInt(100)}%)`);
            // console.log(`Initial staking pool: ${await liquidStakingPool.stakingPool()}`);
            // console.log(`Target migration pool: ${await stakingPool2.getAddress()}`);

            const stakeAmount = ethers.parseEther("1000000");
            await token.connect(staker1).approve(liquidStakingPool, stakeAmount);
            await liquidStakingPool.connect(staker1).stake(stakeAmount);

            // console.log(`Total MAT balance after stake: ${ethers.formatEther(await liquidStakingPool.getTotalMATBalance())}`);
            // console.log(`stMAT supply after stake: ${ethers.formatEther(await liquidStakingPool.totalSupply())}`);
            // console.log(`lastRecordedStake: ${ethers.formatEther(await liquidStakingPool.lastRecordedStake())}`);

            // Generate rewards
            await mine(3000);
            await token.rewardDistribution();
            // Calculate rewards and expected fees
            const totalBalanceBeforeFees = await liquidStakingPool.getTotalMATBalance();
            const lastRecordedStakeBeforeFees = await liquidStakingPool.lastRecordedStake();
            const rewardsGenerated = totalBalanceBeforeFees - lastRecordedStakeBeforeFees;
            // console.log(`Total MAT balance before fee collection: ${ethers.formatEther(totalBalanceBeforeFees)}`);
            // console.log(`Last recorded stake before fee collection: ${ethers.formatEther(lastRecordedStakeBeforeFees)}`);
            // console.log(`Rewards generated: ${ethers.formatEther(rewardsGenerated)}`);

            // Collect fees
            // console.log(`Exchange rate before fee collection: ${ethers.formatEther(await liquidStakingPool.getExchangeRateView())}`);
            await liquidStakingPool.exchangeRate();

            // Verify fee collection
            const accumulatedFeesBeforeMigration = await liquidStakingPool.accumulatedFees();
            const lastRecordedStakeAfterFees = await liquidStakingPool.lastRecordedStake();
            // console.log(`Accumulated fees before migration: ${ethers.formatEther(accumulatedFeesBeforeMigration)}`);
            // console.log(`Last recorded stake after fee collection: ${ethers.formatEther(lastRecordedStakeAfterFees)}`);

            // Ensure fees were collected
            expect(accumulatedFeesBeforeMigration).to.be.gt(0);

            // Initiate pool migration
            // console.log("\n=== INITIATING POOL MIGRATION ===");
            await liquidStakingPool.connect(governance).changeStakingPool(await stakingPool2.getAddress());

            const migration = await liquidStakingPool.pendingMigration();
            // console.log(`Migration initiated to pool: ${migration.newPool}`);
            // console.log(`Migration amount: ${ethers.formatEther(migration.amount)}`);
            // console.log(`Migration started at block: ${migration.unstakeBlock}`);

            // Verify fees remain during migration
            const feesAfterInitiatingMigration = await liquidStakingPool.accumulatedFees();
            // console.log(`Accumulated fees after initiating migration: ${ethers.formatEther(feesAfterInitiatingMigration)}`);

            // Fees should be unchanged
            expect(feesAfterInitiatingMigration).to.equal(accumulatedFeesBeforeMigration);

            await mine(605000);

            await liquidStakingPool.completeMigration();
            // console.log(`Migration completed to pool: ${await liquidStakingPool.stakingPool()}`);

            // Verify fees are preserved after migration
            const feesAfterMigration = await liquidStakingPool.accumulatedFees();
            // console.log(`Accumulated fees after completing migration: ${ethers.formatEther(feesAfterMigration)}`);

            // Fees should still match the pre-migration amount
            expect(feesAfterMigration).to.equal(accumulatedFeesBeforeMigration);

            // Test fee withdrawal after migration
            const ownerBalanceBefore = await token.balanceOf(owner.address);

            await liquidStakingPool.connect(governance).withdrawAccumulatedFees(owner.address);

            // Check if it's direct withdrawal or pending
            let pendingWithdrawal = await liquidStakingPool.pendingFeeWithdrawal();
            if (pendingWithdrawal.amount > 0) {
                // console.log(`Fee withdrawal pending: ${ethers.formatEther(pendingWithdrawal.amount)} MAT`);
                // console.log("Mining blocks to complete fee withdrawal unbonding period...");
                await mine(605000);

                await liquidStakingPool.connect(governance).completeFeeWithdrawal(owner.address);
            }

            // Verify fees were withdrawn correctly
            const ownerBalanceAfter = await token.balanceOf(owner.address);
            const withdrawnAmount = ownerBalanceAfter - ownerBalanceBefore;
            // console.log(`Fees withdrawn after migration: ${ethers.formatEther(withdrawnAmount)}`);

            // Final check of accumulated fees
            const finalAccumulatedFees = await liquidStakingPool.accumulatedFees();
            // console.log(`Final accumulated fees: ${ethers.formatEther(finalAccumulatedFees)}`);

            // Fees should be withdrawn
            expect(finalAccumulatedFees).to.equal(0);
            expect(withdrawnAmount).to.equal(accumulatedFeesBeforeMigration); // Withdrawn amount should match the pre-migration fees

            // Ensure exchange rate is correct after migration and fee withdrawal
            const finalExchangeRate = await liquidStakingPool.getExchangeRateView();
            // console.log(`Final exchange rate: ${ethers.formatEther(finalExchangeRate)}`);

            // Generate new rewards in new pool
            await mine(3000);
            await token.rewardDistribution();

            // Check fee collection in new pool
            await liquidStakingPool.exchangeRate();
            const newFees = await liquidStakingPool.accumulatedFees();
            // console.log(`New accumulated fees after migration: ${ethers.formatEther(newFees)}`);

            // Should collect new fees
            expect(newFees).to.be.gt(0);
        });
        it("Should correctly handle fee rate changes mid-operation", async function () {
            /**
             * Tests fee rate changes mid-operation to ensure:
             * 1. Initial rewards are collected at the original rate (10%)
             * 2. After rate change to 15%, only new rewards use the new rate
             * 3. Previously accumulated fees are preserved
             * 4. Exchange rate correctly incorporates fees from multiple rates
             * 5. Staking after rate change receives correct stMAT amount
             * 6. Fee withdrawal works correctly with mixed-rate accumulated fees
             */

            const { liquidStakingPool, token, staker1, staker2, governance } = await loadFixture(deployFixture);
            const initialStake = ethers.parseEther("1000000");
            await token.connect(staker1).approve(liquidStakingPool, initialStake);
            await liquidStakingPool.connect(staker1).stake(initialStake);

            await mine(3000);
            await token.rewardDistribution();

            const totalBalanceBeforeRateChange = await liquidStakingPool.getTotalMATBalance();
            const lastRecordedBeforeRateChange = await liquidStakingPool.lastRecordedStake();
            const rewardsWithInitialRate = totalBalanceBeforeRateChange - lastRecordedBeforeRateChange;

            const initialFeeRate = await liquidStakingPool.lspFee();
            const expectedInitialFees = (rewardsWithInitialRate * initialFeeRate) / BigInt(10000);

            await liquidStakingPool.exchangeRate();
            const feesCollectedWithInitialRate = await liquidStakingPool.accumulatedFees();

            expect(feesCollectedWithInitialRate).to.equal(expectedInitialFees);

            // change fee rate to 15%
            const newFeeRate = 1500; // 15%
            await liquidStakingPool.connect(governance).setLSPFee(newFeeRate);

            expect(await liquidStakingPool.accumulatedFees()).to.equal(feesCollectedWithInitialRate);

            await mine(3000);
            await token.rewardDistribution();

            const totalBalanceAfterRateChange = await liquidStakingPool.getTotalMATBalance();
            const lastRecordedAfterRateChange = await liquidStakingPool.lastRecordedStake();
            const rewardsWithNewRate = totalBalanceAfterRateChange - lastRecordedAfterRateChange;
            const expectedNewRateFees = (rewardsWithNewRate * BigInt(newFeeRate)) / BigInt(10000);

            const feesBeforeSecondCollection = await liquidStakingPool.accumulatedFees();
            await liquidStakingPool.exchangeRate();
            const feesAfterSecondCollection = await liquidStakingPool.accumulatedFees();
            const additionalFeesCollected = feesAfterSecondCollection - feesBeforeSecondCollection;
            const feesDiff = additionalFeesCollected > expectedNewRateFees
                ? additionalFeesCollected - expectedNewRateFees
                : expectedNewRateFees - additionalFeesCollected;
            expect(feesDiff).to.be.lt(ethers.parseEther("0.001")); // Small tolerance for rounding

            const secondStakeAmount = ethers.parseEther("500000");
            await token.connect(staker2).approve(liquidStakingPool, secondStakeAmount);
            const exchangeRateBeforeStake = await liquidStakingPool.getExchangeRateView();
            await liquidStakingPool.connect(staker2).stake(secondStakeAmount);
            const expectedStMAT = (secondStakeAmount * BigInt(1e18)) / exchangeRateBeforeStake;
            const actualStMAT = await liquidStakingPool.balanceOf(staker2.address);
            expect(actualStMAT).to.be.approximately(expectedStMAT, ethers.parseEther("0.001"));

            await mine(3000);
            await token.rewardDistribution();

            // final state          
            await liquidStakingPool.exchangeRate();

            const totalAccumulatedFees = await liquidStakingPool.accumulatedFees();
            const totalMATBalance = await liquidStakingPool.getTotalMATBalance();
            const totalSupply = await liquidStakingPool.totalSupply();

            const effectiveBalance = totalMATBalance - totalAccumulatedFees;
            const expectedExchangeRate = (effectiveBalance * BigInt(1e18)) / totalSupply;
            const actualExchangeRate = await liquidStakingPool.getExchangeRateView();

            expect(actualExchangeRate).to.be.approximately(expectedExchangeRate, ethers.parseEther("0.0001"));

            await liquidStakingPool.connect(governance).withdrawAccumulatedFees(governance.address);

            let pendingWithdrawal = await liquidStakingPool.pendingFeeWithdrawal();
            if (pendingWithdrawal.amount > 0) {
                await mine(605000);
                await liquidStakingPool.connect(governance).completeFeeWithdrawal(governance.address);
            }
            expect(await liquidStakingPool.accumulatedFees()).to.equal(0);
        });
    });
});