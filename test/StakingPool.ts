import {
    loadFixture,
} from "@nomicfoundation/hardhat-toolbox/network-helpers";
import { expect } from "chai";
import hre from "hardhat";
const { ethers, upgrades } = require("hardhat");
import { StakingPool, MATToken, PoolOwnership, StakingPoolFactory } from "../typechain-types";
const { mine } = require("@nomicfoundation/hardhat-network-helpers");

describe("StakingPool", function () {
    async function deployFixture() {
        const [owner, poolOwner, delegator1, delegator2] = await hre.ethers.getSigners();

        const MATTokenFactory = await hre.ethers.getContractFactory("MATToken");
        const token = (await MATTokenFactory.deploy()) as MATToken;
        await token.waitForDeployment();

        // Pool beacon creation
        const StakingPool = await ethers.getContractFactory("StakingPool");
        const beacon = await upgrades.deployBeacon(StakingPool);
        await beacon.waitForDeployment();

        const StakingPoolFactoryFactory = await hre.ethers.getContractFactory("StakingPoolFactory");
        const factory = (await StakingPoolFactoryFactory.deploy()) as StakingPoolFactory;
        await factory.waitForDeployment();

        await token.initialize("MATToken", "MAT", owner, 40_000_000, factory);
        await factory.initialize(token.getAddress(), beacon.getAddress());

        const PoolOwnershipFactory = await hre.ethers.getContractFactory("PoolOwnership");
        const ownershipNFT = PoolOwnershipFactory.attach(await factory.ownershipNFT()) as PoolOwnership;

        await token.transfer(poolOwner, 2_100_000);
        await token.connect(poolOwner).approve(factory, 1_100_000);

        const lockPeriodDays = 730; // 2 years
        const vestingPeriodDays = 365; // 1 year
        const mintTx = await factory.connect(poolOwner).mintPool(
            poolOwner,
            "",
            lockPeriodDays,
            vestingPeriodDays
        );

        const mintReceipt = await mintTx.wait();
        const poolAddress = hre.ethers.getAddress(
            "0x" + BigInt(mintReceipt?.logs[4].data!).toString(16).padStart(40, '0')
        );

        const StakingPoolFactory = await hre.ethers.getContractFactory("StakingPool");
        const pool = StakingPoolFactory.attach(poolAddress) as StakingPool;

        return {
            pool,
            token,
            factory,
            ownershipNFT,
            owner,
            poolOwner,
            delegator1,
            delegator2,
            poolAddress,
            lockPeriodDays,
            vestingPeriodDays
        };
    }


    describe("Initialization", function () {
        it("Should initialize with correct parameters", async function () {
            const { pool, poolOwner, token } = await loadFixture(deployFixture);

            expect(await pool.owner()).to.equal(await poolOwner.getAddress());
            expect(await pool.token()).to.equal(await token.getAddress());
            expect(await pool.selfStake()).to.equal(1_000_000);
            expect(await pool.fee()).to.equal(1000); // 10% default fee
        });

        it("Should set correct initial state variables", async function () {
            const { pool } = await loadFixture(deployFixture);

            expect(await pool.totalStake()).to.equal(1_000_000); // MIN_POOL_SELFSTAKE
            expect(await pool.selfStake()).to.equal(1_000_000);  // MIN_POOL_SELFSTAKE
        });
    });

    describe("Staking Operations", function () {
        it("Should allow delegators to stake tokens", async function () {
            const { pool, token, delegator1 } = await loadFixture(deployFixture);

            await token.transfer(delegator1, 100_000);
            await token.connect(delegator1).approve(pool, 100_000);

            await expect(pool.connect(delegator1).stake(100_000))
                .to.emit(pool, "Staked")
                .withArgs(await delegator1.getAddress(), 100_000);

            expect(await pool.currentStake(await delegator1.getAddress())).to.equal(100_000);
            expect(await pool.totalStake()).to.equal(1_100_000);
        });

        it("Should fail if delegator has insufficient tokens", async function () {
            const { pool, delegator1 } = await loadFixture(deployFixture);

            await expect(pool.connect(delegator1).stake(100_000))
                .to.be.reverted;
        });

        it("Should track multiple stakes from same delegator", async function () {
            const { pool, token, delegator1 } = await loadFixture(deployFixture);

            await token.transfer(delegator1, 200_000);
            await token.connect(delegator1).approve(pool, 200_000);

            await pool.connect(delegator1).stake(100_000);
            await pool.connect(delegator1).stake(50_000);

            expect(await pool.currentStake(await delegator1.getAddress())).to.equal(150_000);
        });
    });

    describe("Unstaking Operations", function () {
        it("Should allow delegators to initiate unstaking", async function () {
            const { pool, token, delegator1 } = await loadFixture(deployFixture);

            await token.transfer(delegator1, 100_000);
            await token.connect(delegator1).approve(pool, 100_000);
            await pool.connect(delegator1).stake(100_000);

            await expect(pool.connect(delegator1).unstake(50_000))
                .to.emit(pool, "Unstaked")
                .withArgs(delegator1.getAddress(), 50_000);

            const unstakes = await pool.pendingUnstakes(await delegator1.getAddress());
            expect(unstakes[0].amount).to.equal(50_000);
        });

        it("Should enforce unbonding period for claims", async function () {
            const { pool, token, delegator1 } = await loadFixture(deployFixture);

            await token.transfer(delegator1, 100_000);
            await token.connect(delegator1).approve(pool, 100_000);
            await pool.connect(delegator1).stake(100_000);
            await pool.connect(delegator1).unstake(50_000);

            await pool.connect(delegator1).claimUnstakes();
            const balanceBefore = await token.balanceOf(delegator1);

            // Should not have received tokens yet
            expect(balanceBefore).to.equal(0);

            for (let i = 0; i < 1001; i++) {
                await hre.ethers.provider.send("evm_mine", []);
            }

            // Now claim should work
            await pool.connect(delegator1).claimUnstakes();
            expect(await token.balanceOf(delegator1)).to.equal(50_000);
        });

        it("Should prevent unstaking more than staked amount", async function () {
            const { pool, token, delegator1 } = await loadFixture(deployFixture);

            await token.transfer(delegator1, 100_000);
            await token.connect(delegator1).approve(pool, 100_000);
            await pool.connect(delegator1).stake(100_000);

            await expect(pool.connect(delegator1).unstake(150_000))
                .to.be.revertedWith("amount bigger than stake");
        });
    });

    describe("Pool Owner Operations", function () {
        it("Should allow owner to change fee within limits", async function () {
            const { pool, poolOwner } = await loadFixture(deployFixture);

            await expect(pool.connect(poolOwner).setFee(1500))
                .to.emit(pool, "FeeChanged")
                .withArgs(1000, 1500);

            expect(await pool.fee()).to.equal(1500);
        });

        it("Should prevent setting fee above maximum", async function () {
            const { pool, poolOwner } = await loadFixture(deployFixture);

            await expect(pool.connect(poolOwner).setFee(2100))
                .to.be.revertedWith("fee is too big");
        });

        it("Should enforce self-stake vesting period", async function () {
            const { pool, token, poolOwner } = await loadFixture(deployFixture);
            const BLOCKS_PER_DAY = 86400 / 3;  // for BNB Chain

            const startBlock = await ethers.provider.getBlockNumber();

            // should fail during lock period
            await expect(pool.connect(poolOwner).unstake(500_000))
                .to.be.revertedWith("amount exceeds available vested amount");

            // should still fail
            await mine(BLOCKS_PER_DAY * 365); // Mine 1 year
            await expect(pool.connect(poolOwner).unstake(500_000))
                .to.be.revertedWith("amount exceeds available vested amount");

            // end of lock period (2 years total)
            await mine(BLOCKS_PER_DAY * 365);
            // halfway through vesting period (6 months)
            const halfVestingBlocks = BLOCKS_PER_DAY * 182;
            await mine(halfVestingBlocks);

            const totalVestingPeriod = BLOCKS_PER_DAY * 365;
            const currentBlock = await ethers.provider.getBlockNumber();
            const blocksSinceVestingStart = currentBlock - startBlock - (BLOCKS_PER_DAY * 730);
            const totalStake = 1_000_000;
            const expectedAmount = Math.floor((totalStake * blocksSinceVestingStart) / totalVestingPeriod);

            const availableAmount = await pool.getAvailableSelfStake();
            expect(availableAmount).to.equal(expectedAmount);

            // unstake
            await expect(pool.connect(poolOwner).unstake(availableAmount))
                .to.emit(pool, "Unstaked")
                .withArgs(poolOwner.address, availableAmount);

            expect(await pool.selfStake()).to.equal(BigInt(1_000_000) - BigInt(availableAmount));
        });
    });

    describe("Reward Distribution", function () {
        it("Should correctly distribute rewards with fees", async function () {
            const { pool, token, delegator1 } = await loadFixture(deployFixture);

            await token.transfer(delegator1, 1_000_000);
            await token.connect(delegator1).approve(pool, 1_000_000);
            await pool.connect(delegator1).stake(1_000_000);

            const initialDelegatorStake = await pool.currentStake(await delegator1.getAddress());
            const initialSelfStake = await pool.selfStake();

            await hre.network.provider.request({
                method: "hardhat_impersonateAccount",
                params: [token.target],
            });
            await hre.network.provider.send("hardhat_setBalance", [
                token.target,
                "0x100000000000000000",
            ]);
            const tokenSigner = await hre.ethers.getSigner(token.target.toString());
            await pool.connect(tokenSigner).replenish(1000);

            const finalDelegatorStake = await pool.currentStake(await delegator1.getAddress());
            const finalSelfStake = await pool.selfStake();

            // Delegator should get 50% - 10% fee = 45% of rewards
            expect(BigInt(finalDelegatorStake) - BigInt(initialDelegatorStake)).to.equal(450);

            // Pool owner should get 50% + 10% fee = 55% of rewards
            expect(BigInt(finalSelfStake) - BigInt(initialSelfStake)).to.equal(550);
        });

        it("Should handle rewards with multiple delegators", async function () {
            const { pool, token, delegator1, delegator2 } = await loadFixture(deployFixture);

            // Setup stakes (delegator1: 600k, delegator2: 400k)
            await token.transfer(delegator1, 600_000);
            await token.transfer(delegator2, 400_000);
            await token.connect(delegator1).approve(pool, 600_000);
            await token.connect(delegator2).approve(pool, 400_000);
            await pool.connect(delegator1).stake(600_000);
            await pool.connect(delegator2).stake(400_000);

            const initialStake1 = BigInt(await pool.currentStake(await delegator1.getAddress()));
            const initialStake2 = BigInt(await pool.currentStake(await delegator2.getAddress()));

            // Distribute 1000 tokens as reward
            await hre.network.provider.request({
                method: "hardhat_impersonateAccount",
                params: [token.target],
            });
            await hre.network.provider.send("hardhat_setBalance", [
                token.target,
                "0x100000000000000000",
            ]);
            const tokenSigner = await hre.ethers.getSigner(token.target.toString());
            await pool.connect(tokenSigner).replenish(1000);

            const stake1Increase = BigInt(await pool.currentStake(await delegator1.getAddress())) - initialStake1;
            const stake2Increase = BigInt(await pool.currentStake(await delegator2.getAddress())) - initialStake2;

            // delegator1 should get 60% of delegator portion (after fee)
            // delegator2 should get 40% of delegator portion (after fee)
            expect((stake1Increase * BigInt(10)) / stake2Increase).to.equal(15);
        });
    });
    describe("Vesting and Lockup Mechanics", function () {
        const BLOCKS_PER_DAY = 28800; // 86400 / 3 for BNB Chain

        describe("Initial Setup", function () {
            it("Should initialize with correct vesting parameters", async function () {
                const { pool } = await loadFixture(deployFixture);
                const schedule = await pool.getVestingSchedule();
                expect(schedule.lockPeriodDays).to.equal(730); // 2 years
                expect(schedule.vestingDurationDays).to.equal(365); // 1 year
            });

            it("Should start with zero available stake", async function () {
                const { pool } = await loadFixture(deployFixture);
                expect(await pool.getAvailableSelfStake()).to.equal(0);
                expect(await pool.getDailyVestingRate()).to.equal(0);
            });
        });

        describe("Lock Period", function () {
            it("Should prevent any withdrawals during lock period", async function () {
                const { pool, poolOwner } = await loadFixture(deployFixture);

                await expect(pool.connect(poolOwner).unstake(1))
                    .to.be.revertedWith("amount exceeds available vested amount");

                // in middle of lock period
                await mine(BLOCKS_PER_DAY * 365); // 1 year
                await expect(pool.connect(poolOwner).unstake(1))
                    .to.be.revertedWith("amount exceeds available vested amount");

                // at end of lock period minus 1 day
                await mine(BLOCKS_PER_DAY * 364);
                await expect(pool.connect(poolOwner).unstake(1))
                    .to.be.revertedWith("amount exceeds available vested amount");
            });

            it("Should track additional stakes during lock period", async function () {
                const { pool, poolOwner, token } = await loadFixture(deployFixture);

                // adding more stake during lock
                await token.connect(poolOwner).approve(pool, 500_000);
                await pool.connect(poolOwner).stake(500_000);

                expect(await pool.selfStake()).to.equal(1_500_000);
                expect(await pool.getAvailableSelfStake()).to.equal(0);
            });
        });

        describe("Vesting Period", function () {
            it("Should calculate correct daily vesting rate", async function () {
                const { pool } = await loadFixture(deployFixture);

                // end of lock period plus one day to ensure we're in vesting period
                await mine(BLOCKS_PER_DAY * 731); // 2 years + 1 day

                // daily rate should be total amount / vesting days
                const totalAmount = 1_000_000;
                const vestingDays = 365;
                const expectedDailyRate = Math.floor(totalAmount / vestingDays);

                const actualRate = await pool.getDailyVestingRate();
                expect(actualRate).to.equal(expectedDailyRate);
            });


            it("Should vest linearly during vesting period", async function () {
                const { pool } = await loadFixture(deployFixture);
                const startBlock = await ethers.provider.getBlockNumber();

                // start of vesting
                await mine(BLOCKS_PER_DAY * 730); // 2 years

                // 25% through vesting
                await mine(BLOCKS_PER_DAY * 91); // ~3 months
                const availableAt25 = await pool.getAvailableSelfStake();

                const expectedAt25 = Math.floor((1_000_000 * (BLOCKS_PER_DAY * 91)) / (BLOCKS_PER_DAY * 365));
                expect(availableAt25).to.be.closeTo(
                    BigInt(expectedAt25),
                    BigInt(5000)
                );
            });

            it("Should handle multiple partial withdrawals during vesting", async function () {
                const { pool, poolOwner } = await loadFixture(deployFixture);
                const startBlock = await ethers.provider.getBlockNumber();
                
                // 50% through vesting period after lock
                await mine(BLOCKS_PER_DAY * 730); // Lock period
                const vestingStartBlock = await ethers.provider.getBlockNumber();
                await mine(BLOCKS_PER_DAY * 182); // ~6 months of vesting
            
                // initial state
                const initialSelfStake = await pool.selfStake();
                console.log('Initial self stake:', initialSelfStake.toString());
            
                // first available amount
                const firstAvailable = await pool.getAvailableSelfStake();
                console.log('First available:', firstAvailable.toString());
            
                // withdrawing half of available
                const firstWithdrawal = Math.floor(Number(firstAvailable) / 2);
                await pool.connect(poolOwner).unstake(firstWithdrawal);
                console.log('First withdrawal:', firstWithdrawal);
            
                // reduced self stake
                const reducedSelfStake = await pool.selfStake();
                console.log('Self stake after withdrawal:', reducedSelfStake.toString());
            
                // another 3 months
                await mine(BLOCKS_PER_DAY * 91);
            
                // current block for calculation
                const currentBlock = await ethers.provider.getBlockNumber();
                const vestedBlocks = currentBlock - vestingStartBlock;
                const vestingDuration = BLOCKS_PER_DAY * 365; // 1 year in blocks
            
                const totalVestedAmount = Math.floor((Number(reducedSelfStake) * vestedBlocks) / vestingDuration);
                const expectedAvailable = totalVestedAmount - firstWithdrawal;
            
                console.log('Vested blocks:', vestedBlocks);
                console.log('Vesting duration:', vestingDuration);
                console.log('Total vested amount:', totalVestedAmount);
                console.log('Total withdrawn:', firstWithdrawal);
                console.log('Expected available:', expectedAvailable);
            
                const actualAvailable = await pool.getAvailableSelfStake();
                console.log('Actual available:', actualAvailable.toString());
            
                expect(actualAvailable).to.be.closeTo(
                    BigInt(expectedAvailable),
                    BigInt(10000)
                );
            
                // second withdrawal
                await pool.connect(poolOwner).unstake(Number(actualAvailable));
                
                // verifying total withdrawn
                const totalWithdrawn = await pool.totalWithdrawnSelfStake();
                expect(totalWithdrawn).to.equal(BigInt(firstWithdrawal) + actualAvailable);
            });
        });

        describe("Post-Vesting Period", function () {
            it("Should allow full withdrawal after complete vesting", async function () {
                const { pool, poolOwner } = await loadFixture(deployFixture);

                await mine(BLOCKS_PER_DAY * 730); // Lock period
                await mine(BLOCKS_PER_DAY * 365); // Vesting period

                const fullAmount = await pool.selfStake();
                await expect(pool.connect(poolOwner).unstake(fullAmount))
                    .to.emit(pool, "Unstaked")
                    .withArgs(poolOwner.address, fullAmount);

                expect(await pool.selfStake()).to.equal(0);
            });

            it("Should handle additional stakes after vesting period", async function () {
                const { pool, poolOwner, token } = await loadFixture(deployFixture);

                // past full vesting
                await mine(BLOCKS_PER_DAY * 1095); // 3 years

                // add more stake
                await token.connect(poolOwner).approve(pool, 500_000);
                await pool.connect(poolOwner).stake(500_000);

                // new stake should be immediately available
                const available = await pool.getAvailableSelfStake();
                expect(available).to.equal(1_500_000); // Original 1M + new 500K
            });
        });

        describe("Edge Cases and Security", function () {
            it("Should handle zero stake edge case", async function () {
                const { pool, poolOwner } = await loadFixture(deployFixture);

                // mining to full vesting period and withdraw everything
                await mine(BLOCKS_PER_DAY * 1095); // 3 years
                const fullAmount = await pool.selfStake();
                await pool.connect(poolOwner).unstake(fullAmount);

                // calculations with zero stake
                expect(await pool.getAvailableSelfStake()).to.equal(0);
                expect(await pool.getDailyVestingRate()).to.equal(0);
            });

            it("Should prevent non-owner from accessing locked stake", async function () {
                const { pool, delegator1 } = await loadFixture(deployFixture);
                await mine(BLOCKS_PER_DAY * 1095);
                await expect(pool.connect(delegator1).unstake(1_000_000))
                    .to.be.revertedWith("amount bigger than stake");
            });

            it("Should track total withdrawn amount correctly", async function () {
                const { pool, poolOwner } = await loadFixture(deployFixture);

                // 75% through vesting after lock
                await mine(BLOCKS_PER_DAY * 730);
                await mine(BLOCKS_PER_DAY * 273);

                // multiple withdrawals
                await pool.connect(poolOwner).unstake(250_000);
                await mine(BLOCKS_PER_DAY * 30);
                await pool.connect(poolOwner).unstake(250_000);

                expect(await pool.totalWithdrawnSelfStake()).to.equal(500_000);
            });
        });
    });
});