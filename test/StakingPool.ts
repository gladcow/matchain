import {
    loadFixture,
} from "@nomicfoundation/hardhat-toolbox/network-helpers";
import { expect } from "chai";
import hre from "hardhat";
const { ethers, upgrades } = require("hardhat");
import {StakingPool, MATToken, PoolOwnership, StakingPoolFactory, MatchConfig} from "../typechain-types";
import {weiToHumanReadableString} from "hardhat/internal/util/wei-values";
const { mine } = require("@nomicfoundation/hardhat-network-helpers");

describe("StakingPool", function () {
    // Constants for vesting and lockup periods
    const MIN_LOCK_PERIOD_DAYS = 730;    // 2 years
    const MIN_VESTING_PERIOD_DAYS = 1095; // 3 years
    const BLOCKS_PER_DAY = 2 * 86400;  // 86400 * 2 for Matchain

    async function deployFixture() {
        const [owner, poolOwner, delegator1, delegator2] = await hre.ethers.getSigners();

        // config creation
        const MatchConfigFactory = await ethers.getContractFactory("MatchConfig");
        const config = (await MatchConfigFactory.deploy()) as MatchConfig;
        await config.waitForDeployment();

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

        // contracts initialization
        await config.initialize(owner.address);
        await config.setToken(token.target);
        await config.setPoolFactory(factory.target);
        await token.initialize("Matchain", "MAT", owner, config.target);
        await factory.initialize(config.target, beacon.target);

        const PoolOwnershipFactory = await hre.ethers.getContractFactory("PoolOwnership");
        const ownershipNFT = PoolOwnershipFactory.attach(await factory.ownershipNFT()) as PoolOwnership;

        await token.transfer(poolOwner, BigInt(2_100_000) * BigInt(10 ** 18));
        await token.connect(poolOwner).approve(factory, BigInt(1_100_000) * BigInt(10 ** 18));

        const mintTx = await factory.connect(poolOwner).mintPool(
            poolOwner,
            "",
            MIN_LOCK_PERIOD_DAYS,
            MIN_VESTING_PERIOD_DAYS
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
            poolAddress
        };
    }


    describe("Initialization", function () {
        it("Should initialize with correct parameters", async function () {
            const { pool, poolOwner, token } = await loadFixture(deployFixture);

            expect(await pool.owner()).to.equal(await poolOwner.getAddress());
            expect(await pool.token()).to.equal(await token.getAddress());
            expect(await pool.currentStake(poolOwner)).to.equal(BigInt(1_000_000) * BigInt(10 ** 18));
            expect(await pool.fee()).to.equal(1000); // 10% default fee
        });

        it("Should set correct initial state variables", async function () {
            const { pool, poolOwner } = await loadFixture(deployFixture);

            expect(await pool.totalStake()).to.equal(BigInt(1_000_000) * BigInt(10 ** 18)); // MIN_POOL_SELFSTAKE
            expect(await pool.currentStake(poolOwner)).to.equal(BigInt(1_000_000) * BigInt(10 ** 18));  // MIN_POOL_SELFSTAKE
        });
    });

    describe("Pool Creation Validation", function () {
        const MIN_LOCK_PERIOD_DAYS = 730;    // 2 years
        const MIN_VESTING_PERIOD_DAYS = 1095; // 3 years

        it("Should reject pool creation with lock period less than 2 years", async function () {
            const { token, factory, poolOwner } = await loadFixture(deployFixture);
            await token.transfer(poolOwner, BigInt(2_100_000) * BigInt(10 ** 18));
            await token.connect(poolOwner).approve(factory, BigInt(1_100_000) * BigInt(10 ** 18));
            await expect(
                factory.connect(poolOwner).mintPool(
                    poolOwner,
                    "",
                    365,  // 1 year lock period
                    MIN_VESTING_PERIOD_DAYS
                )
            ).to.be.revertedWith("Lock period must be at least 2 years");
        });

        it("Should reject pool creation with vesting period less than 3 years", async function () {
            const { token, factory, poolOwner } = await loadFixture(deployFixture);
            await token.transfer(poolOwner, BigInt(2_100_000) * BigInt(10 ** 18));
            await token.connect(poolOwner).approve(factory, BigInt(1_100_000) * BigInt(10 ** 18));
            await expect(
                factory.connect(poolOwner).mintPool(
                    poolOwner,
                    "",
                    MIN_LOCK_PERIOD_DAYS,
                    730  // 2 year vesting period
                )
            ).to.be.revertedWith("Vesting period must be at least 3 years");
        });

        it("Should accept pool creation with minimum required periods", async function () {
            const { token, factory, poolOwner } = await loadFixture(deployFixture);
            await token.transfer(poolOwner, BigInt(2_100_000) * BigInt(10 ** 18));
            await token.connect(poolOwner).approve(factory, BigInt(1_100_000) * BigInt(10 ** 18));
            await expect(
                factory.connect(poolOwner).mintPool(
                    poolOwner,
                    "",
                    MIN_LOCK_PERIOD_DAYS,    // 2 years
                    MIN_VESTING_PERIOD_DAYS  // 3 years
                )
            ).to.not.be.reverted;
        });

        it("Should accept pool creation with periods greater than minimum", async function () {
            const { token, factory, poolOwner } = await loadFixture(deployFixture);
            await token.transfer(poolOwner, BigInt(2_100_000) * BigInt(10 ** 18));
            await token.connect(poolOwner).approve(factory, BigInt(1_100_000) * BigInt(10 ** 18));
            await expect(
                factory.connect(poolOwner).mintPool(
                    poolOwner,
                    "",
                    1095,  // 3 years lock
                    1460   // 4 years vesting
                )
            ).to.not.be.reverted;
        });

        it("Should verify correct parameters after pool creation", async function () {
            const { token, factory, poolOwner } = await loadFixture(deployFixture);
            await token.transfer(poolOwner, BigInt(2_100_000) * BigInt(10 ** 18));
            await token.connect(poolOwner).approve(factory, BigInt(1_100_000) * BigInt(10 ** 18));
            const tx = await factory.connect(poolOwner).mintPool(
                poolOwner,
                "",
                MIN_LOCK_PERIOD_DAYS,
                MIN_VESTING_PERIOD_DAYS
            );
            const receipt = await tx.wait();
            const poolAddress = ethers.getAddress(
                "0x" + BigInt(receipt?.logs[4].data!).toString(16).padStart(40, '0')
            );
            const StakingPoolFactory = await ethers.getContractFactory("StakingPool");
            const pool = StakingPoolFactory.attach(poolAddress) as StakingPool;
            const schedule = await pool.getVestingSchedule();
            expect(schedule.lockPeriodDays).to.equal(MIN_LOCK_PERIOD_DAYS);
            expect(schedule.vestingDurationDays).to.equal(MIN_VESTING_PERIOD_DAYS);
        });

        it("Should reject zero periods", async function () {
            const { token, factory, poolOwner } = await loadFixture(deployFixture);
            await token.transfer(poolOwner, BigInt(2_100_000) * BigInt(10 ** 18));
            await token.connect(poolOwner).approve(factory, BigInt(1_100_000) * BigInt(10 ** 18));
            await expect(
                factory.connect(poolOwner).mintPool(
                    poolOwner,
                    "",
                    0,
                    MIN_VESTING_PERIOD_DAYS
                )
            ).to.be.revertedWith("Lock period must be at least 2 years");
            await expect(
                factory.connect(poolOwner).mintPool(
                    poolOwner,
                    "",
                    MIN_LOCK_PERIOD_DAYS,
                    0
                )
            ).to.be.revertedWith("Vesting period must be at least 3 years");
        });
    });

    describe("Staking Operations", function () {
        it("Should allow delegators to stake tokens", async function () {
            const { pool, token, delegator1 } = await loadFixture(deployFixture);

            const stakingAmount = BigInt(10_000) * BigInt(10 ** 18);
            await token.transfer(delegator1, stakingAmount);
            await token.connect(delegator1).approve(pool, stakingAmount);

            await expect(pool.connect(delegator1).stake(stakingAmount))
                .to.emit(pool, "Staked")
                .withArgs(await delegator1.getAddress(), stakingAmount);

            expect(await pool.currentStake(await delegator1.getAddress())).to.equal(stakingAmount);
            expect(await pool.totalStake()).to.equal(BigInt(1_000_000) * BigInt(10 ** 18) + stakingAmount);
        });

        it("Rounding errors in current stake calculation", async function () {
            const { pool, token, delegator1, delegator2,  poolOwner } = await loadFixture(deployFixture);

            await token.transfer(delegator2, BigInt(1_234_137) * BigInt(10**18));
            await token.connect(delegator2).approve(pool, BigInt(1_234_137) * BigInt(10**18));

            await expect(pool.connect(delegator2).stake(BigInt(1_234_137) * BigInt(10**18)))
                .to.emit(pool, "Staked");

            await token.transfer(poolOwner, BigInt(5671) * BigInt(10**18));
            await token.connect(poolOwner).approve(pool, BigInt(5671) * BigInt(10**18));

            await expect(pool.connect(poolOwner).stake(BigInt(5671) * BigInt(10**18)))
                .to.emit(pool, "Staked");

            await mine(175);
            await token.rewardDistribution();

            const stakingAmount = BigInt(10_000) * BigInt(10 ** 18);
            await token.transfer(delegator1, stakingAmount);
            await token.connect(delegator1).approve(pool, stakingAmount);

            await expect(pool.connect(delegator1).stake(stakingAmount))
                .to.emit(pool, "Staked")
                .withArgs(await delegator1.getAddress(), stakingAmount);

            expect(await pool.currentStake(await delegator1.getAddress())).to.equal(stakingAmount);
        });

        it("Should fail if delegator has insufficient tokens", async function () {
            const { pool, delegator1 } = await loadFixture(deployFixture);

            await expect(pool.connect(delegator1).stake(BigInt(100_000) * BigInt(10 ** 18)))
                .to.be.reverted;
        });

        it("Should track multiple stakes from same delegator", async function () {
            const { pool, token, delegator1 } = await loadFixture(deployFixture);

            await token.transfer(delegator1, BigInt(200_000) * BigInt(10 ** 18));
            await token.connect(delegator1).approve(pool, BigInt(200_000) * BigInt(10 ** 18));

            await pool.connect(delegator1).stake(BigInt(100_000) * BigInt(10 ** 18));
            await pool.connect(delegator1).stake(BigInt(50_000) * BigInt(10 ** 18));

            expect(await pool.currentStake(await delegator1.getAddress())).to.equal(BigInt(150_000) * BigInt(10 ** 18));
        });
        it("Should increase totalStaked when owner increases selfstake", async function () {
            const { pool, token, poolOwner } = await loadFixture(deployFixture);

            expect(await pool.totalStake()).to.equal(BigInt(1_000_000) * BigInt(10 ** 18));
            await token.connect(poolOwner).approve(pool, BigInt(100) * BigInt(10 ** 18));
            await expect(pool.connect(poolOwner).stake(BigInt(100) * BigInt(10 ** 18)))
                .to.emit(pool, "Staked")
                .withArgs(await poolOwner.getAddress(), BigInt(100) * BigInt(10 ** 18));

            expect(await pool.totalStake()).to.equal(BigInt(1_000_100) * BigInt(10 ** 18));
        });

    });

    describe("Unstaking Operations", function () {
        it("Should allow delegators to initiate unstaking", async function () {
            const { pool, token, delegator1 } = await loadFixture(deployFixture);

            await token.transfer(delegator1, BigInt(100_000) * BigInt(10 ** 18));
            await token.connect(delegator1).approve(pool, BigInt(100_000) * BigInt(10 ** 18));
            await pool.connect(delegator1).stake(BigInt(100_000) * BigInt(10 ** 18));

            await expect(pool.connect(delegator1).unstake(BigInt(50_000) * BigInt(10 ** 18)))
                .to.emit(pool, "Unstaked")
                .withArgs(delegator1.getAddress(), BigInt(50_000) * BigInt(10 ** 18));

            const unstakes = await pool.pendingUnstakes(await delegator1.getAddress());
            expect(unstakes[0].amount).to.equal(BigInt(50_000) * BigInt(10 ** 18));
        });

        it("Should enforce unbonding period for claims", async function () {
            const { pool, token, delegator1 } = await loadFixture(deployFixture);

            await token.transfer(delegator1, BigInt(100_000) * BigInt(10 ** 18));
            await token.connect(delegator1).approve(pool, BigInt(100_000) * BigInt(10 ** 18));
            await pool.connect(delegator1).stake(BigInt(100_000) * BigInt(10 ** 18));
            await pool.connect(delegator1).unstake(BigInt(50_000) * BigInt(10 ** 18));

            await expect(pool.connect(delegator1).claimUnstakes()).to.be.revertedWith("no claimable funds");
            const balanceBefore = await token.balanceOf(delegator1);

            // Should not have received tokens yet
            expect(balanceBefore).to.equal(0);

            await mine(2 * 24 * 60 * 60 * 8);

            // Now claim should work
            await pool.connect(delegator1).claimUnstakes();
            expect(await token.balanceOf(delegator1)).to.equal(BigInt(50_000) * BigInt(10 ** 18));
        });

        it("Should prevent unstaking more than staked amount", async function () {
            const { pool, token, delegator1 } = await loadFixture(deployFixture);

            await token.transfer(delegator1, BigInt(100_000) * BigInt(10 ** 18));
            await token.connect(delegator1).approve(pool, BigInt(100_000) * BigInt(10 ** 18));
            await pool.connect(delegator1).stake(BigInt(100_000) * BigInt(10 ** 18));

            await expect(pool.connect(delegator1).unstake(BigInt(150_000) * BigInt(10 ** 18)))
                .to.be.revertedWith("amount bigger than stake");
        });
    });

    describe("Claiming Operations", function () {
        it("Should claim correct amount after reward distribution and unbonding period for claims", async function () {
            const { pool, token, delegator1 } = await loadFixture(deployFixture);

            await token.transfer(delegator1, BigInt(1_000_000) * BigInt(10 ** 18));
            await token.connect(delegator1).approve(pool, BigInt(1_000_000) * BigInt(10 ** 18));
            await pool.connect(delegator1).stake(BigInt(1_000_000) * BigInt(10 ** 18));

            const initialDelegatorStake = await pool.currentStake(delegator1);
            await hre.network.provider.request({
                method: "hardhat_impersonateAccount",
                params: [token.target],
            });
            await hre.network.provider.send("hardhat_setBalance", [
                token.target,
                "0x100000000000000000",
            ]);
            const tokenSigner = await hre.ethers.getSigner(token.target.toString());
            await pool.connect(tokenSigner).replenish(BigInt(1_000) * BigInt(10 ** 18));

            const finalDelegatorStake = await pool.currentStake(delegator1);
            // Delegator should get 50% - 10% fee = 45% of rewards
            expect(BigInt(finalDelegatorStake) - BigInt(initialDelegatorStake)).to.equal(BigInt(450) * BigInt(10 ** 18));

            await pool.connect(delegator1).unstake(finalDelegatorStake);

            const balanceBefore = await token.balanceOf(delegator1);
            // Should not have received tokens yet
            expect(balanceBefore).to.equal(0);

            await mine(2 * 24 * 60 * 60 * 8);

            // Now claim should work
            await pool.connect(delegator1).claimUnstakes();
            expect(await token.balanceOf(delegator1)).to.equal(finalDelegatorStake);
        });
        it("Should claim correct amount with several pending unstakes", async function () {
            const { pool, token, delegator1 } = await loadFixture(deployFixture);

            await token.transfer(delegator1, BigInt(1_000_000) * BigInt(10 ** 18));
            await token.connect(delegator1).approve(pool, BigInt(1_000_000) * BigInt(10 ** 18));
            await pool.connect(delegator1).stake(BigInt(1_000_000) * BigInt(10 ** 18));

            await pool.connect(delegator1).unstake(BigInt(100_000) * BigInt(10 ** 18));
            await pool.connect(delegator1).unstake(BigInt(100_000) * BigInt(10 ** 18));
            await mine(10_000);
            await pool.connect(delegator1).unstake(BigInt(100_000) * BigInt(10 ** 18));
            await mine(10_000);
            await pool.connect(delegator1).unstake(BigInt(100_000) * BigInt(10 ** 18));

            const initialUnstakes = await pool.pendingUnstakes(delegator1.address);
            expect(initialUnstakes.length).to.equal(3); // 2 first unstakes should be aggregated

            await mine(2 * 7 * 24 * 60 * 60 - 20_000);
            await pool.connect(delegator1).safeClaimUnstakes();
            const finalUnstakes = await pool.pendingUnstakes(delegator1.address);
            expect(finalUnstakes.length).to.equal(2);
        });
    });

    describe("Pool Owner Operations", function () {
        it("Should allow owner to change fee within limits", async function () {
            const { pool, poolOwner } = await loadFixture(deployFixture);
            await mine(2 * 24 * 60 * 60 * 15);
            await expect(pool.connect(poolOwner).setFee(1500))
                .to.emit(pool, "FeeChanged")
                .withArgs(1000, 1500);

            expect(await pool.fee()).to.equal(1500);
        });

        it("Should prevent setting fee above maximum", async function () {
            const { pool, poolOwner } = await loadFixture(deployFixture);

            await mine(24 * 60 * 60 * 15);
            await expect(pool.connect(poolOwner).setFee(2100))
                .to.be.revertedWith("fee is too big");
        });

        it("Should enforce self-stake vesting period", async function () {
            const { pool, poolOwner } = await loadFixture(deployFixture);

            const startBlock = await ethers.provider.getBlockNumber();

            // should fail during lock period
            await expect(pool.connect(poolOwner).unstake(500_000))
                .to.be.revertedWith("amount exceeds available vested amount");

            // should still fail at 1 year
            await mine(BLOCKS_PER_DAY * 365);
            await expect(pool.connect(poolOwner).unstake(500_000))
                .to.be.revertedWith("amount exceeds available vested amount");

            // Move to end of lock period (2 years total)
            await mine(BLOCKS_PER_DAY * 365);

            // Move halfway through vesting period (1.5 years of 3 year vesting)
            const halfVestingBlocks = BLOCKS_PER_DAY * Math.floor(MIN_VESTING_PERIOD_DAYS / 2);
            await mine(halfVestingBlocks);

            const totalVestingPeriod = BLOCKS_PER_DAY * MIN_VESTING_PERIOD_DAYS;
            const currentBlock = await ethers.provider.getBlockNumber();
            const blocksSinceVestingStart = currentBlock - startBlock - (BLOCKS_PER_DAY * MIN_LOCK_PERIOD_DAYS);
            const totalStake = BigInt(1_000_000) * BigInt(10 ** 18);
            const expectedAmount =
                (totalStake * BigInt(blocksSinceVestingStart)) / BigInt(totalVestingPeriod);

            const availableAmount = await pool.getAvailableSelfStake();
            expect(availableAmount).to.be.closeTo(
                BigInt(expectedAmount),
                BigInt(5000) * BigInt(10 ** 18)  // tolerance due to block timing variations
            );

            // unstake
            await expect(pool.connect(poolOwner).unstake(availableAmount))
                .to.emit(pool, "Unstaked")
                .withArgs(poolOwner.address, availableAmount);

            expect(await pool.currentStake(poolOwner)).to.equal(BigInt(1_000_000) * BigInt(10 ** 18) - availableAmount);
        });

        it("Should allow transfer ownership", async function () {
            const { pool, token, poolOwner, delegator1 } = await loadFixture(deployFixture);

            await token.transfer(delegator1, BigInt(100_000) * BigInt(10 ** 18));
            await token.connect(delegator1).approve(pool, BigInt(100_000) * BigInt(10 ** 18));
            await pool.connect(delegator1).stake(BigInt(100_000) * BigInt(10 ** 18));

            expect(await pool.currentStake(delegator1.address)).to.equal(BigInt(100_000) * BigInt(10 ** 18));
            expect(await pool.currentStake(await pool.owner())).to.equal(BigInt(1_000_000) * BigInt(10 ** 18));
            expect(await pool.totalStake()).to.equal(BigInt(1_100_000) * BigInt(10 ** 18));

            await expect(pool.connect(poolOwner).transferOwnership(delegator1))
                .to.emit(pool, "OwnershipTransferred")
                .withArgs(poolOwner, delegator1);

            expect(await pool.owner()).to.equal(delegator1);
            expect(await pool.currentStake(await pool.owner())).to.equal(BigInt(1_100_000) * BigInt(10 ** 18));
        });

        it("Should allow transfer ownership with NFT transfer", async function () {
            const { pool, token, poolOwner, delegator1, ownershipNFT } = await loadFixture(deployFixture);

            await token.transfer(delegator1, BigInt(100_000) * BigInt(10 ** 18));
            await token.connect(delegator1).approve(pool, BigInt(100_000) * BigInt(10 ** 18));
            await pool.connect(delegator1).stake(BigInt(100_000) * BigInt(10 ** 18));

            expect(await pool.currentStake(delegator1.address)).to.equal(BigInt(100_000) * BigInt(10 ** 18));
            expect(await pool.currentStake(await pool.owner())).to.equal(BigInt(1_000_000) * BigInt(10 ** 18));
            expect(await pool.totalStake()).to.equal(BigInt(1_100_000) * BigInt(10 ** 18));

            await ownershipNFT.connect(poolOwner).transferFrom(poolOwner, delegator1, BigInt(pool.target.toString()));
            expect(await pool.owner()).to.equal(delegator1);
            expect(await pool.currentStake(await pool.owner())).to.equal(BigInt(1_100_000) * BigInt(10 ** 18));
        });
    });

    describe("Reward Distribution", function () {
        it("Should correctly distribute rewards with fees", async function () {
            const { pool, token, poolOwner, delegator1 } = await loadFixture(deployFixture);

            await token.transfer(delegator1, BigInt(1_000_000) * BigInt(10 ** 18));
            await token.connect(delegator1).approve(pool, BigInt(1_000_000) * BigInt(10 ** 18));
            await pool.connect(delegator1).stake(BigInt(1_000_000) * BigInt(10 ** 18));

            const initialDelegatorStake = await pool.currentStake(delegator1);
            const initialSelfStake = await pool.currentStake(poolOwner);
            const initialTotalStake = await pool.totalStake();

            await hre.network.provider.request({
                method: "hardhat_impersonateAccount",
                params: [token.target],
            });
            await hre.network.provider.send("hardhat_setBalance", [
                token.target,
                "0x100000000000000000",
            ]);
            const tokenSigner = await hre.ethers.getSigner(token.target.toString());
            await pool.connect(tokenSigner).replenish(BigInt(1_000) * BigInt(10 ** 18));

            const finalDelegatorStake = await pool.currentStake(delegator1);
            const finalSelfStake = await pool.currentStake(poolOwner);
            const finalTotalStake = await pool.totalStake();

            // Delegator should get 50% - 10% fee = 45% of rewards
            expect(BigInt(finalDelegatorStake) - BigInt(initialDelegatorStake)).to.equal(BigInt(450) * BigInt(10 ** 18));

            // Pool owner should get 50% + 10% fee = 55% of rewards
            expect(finalSelfStake - initialSelfStake).closeTo(BigInt(550) * BigInt(10 ** 18), BigInt(1));

            expect(finalTotalStake - initialTotalStake).closeTo(BigInt(1_000) * BigInt(10 ** 18), BigInt(1));
        });

        it("Should handle rewards with multiple delegators", async function () {
            const { pool, token, delegator1, delegator2 } = await loadFixture(deployFixture);

            // delegator1: 600k, delegator2: 400k
            await token.transfer(delegator1, BigInt(600_000) * BigInt(10 ** 18));
            await token.transfer(delegator2, BigInt(400_000) * BigInt(10 ** 18));
            await token.connect(delegator1).approve(pool, BigInt(600_000) * BigInt(10 ** 18));
            await token.connect(delegator2).approve(pool, BigInt(400_000) * BigInt(10 ** 18));
            await pool.connect(delegator1).stake(BigInt(600_000) * BigInt(10 ** 18));
            await pool.connect(delegator2).stake(BigInt(400_000) * BigInt(10 ** 18));

            const initialStake1 = BigInt(await pool.currentStake(await delegator1.getAddress()));
            const initialStake2 = BigInt(await pool.currentStake(await delegator2.getAddress()));

            // 1000 tokens as reward
            await hre.network.provider.request({
                method: "hardhat_impersonateAccount",
                params: [token.target],
            });
            await hre.network.provider.send("hardhat_setBalance", [
                token.target,
                "0x100000000000000000",
            ]);
            const tokenSigner = await hre.ethers.getSigner(token.target.toString());
            await pool.connect(tokenSigner).replenish(BigInt(1000) * BigInt(10 ** 18));

            const stake1Increase = BigInt(await pool.currentStake(await delegator1.getAddress())) - initialStake1;
            const stake2Increase = BigInt(await pool.currentStake(await delegator2.getAddress())) - initialStake2;

            // delegator1 should get 60% of delegator portion (after fee)
            // delegator2 should get 40% of delegator portion (after fee)
            expect((stake1Increase * BigInt(10)) / stake2Increase).to.equal(15);
        });
    });
    describe("Vesting and Lockup Mechanics", function () {
        describe("Initial Setup", function () {
            it("Should initialize with correct vesting parameters", async function () {
                const { pool } = await loadFixture(deployFixture);
                const schedule = await pool.getVestingSchedule();
                expect(schedule.lockPeriodDays).to.equal(MIN_LOCK_PERIOD_DAYS);
                expect(schedule.vestingDurationDays).to.equal(MIN_VESTING_PERIOD_DAYS);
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

                // immediate withdrawal
                await expect(pool.connect(poolOwner).unstake(1))
                    .to.be.revertedWith("amount exceeds available vested amount");

                // at 1 year
                await mine(BLOCKS_PER_DAY * 365);
                await expect(pool.connect(poolOwner).unstake(1))
                    .to.be.revertedWith("amount exceeds available vested amount");

                // just before lock period ends
                await mine(BLOCKS_PER_DAY * 364);
                await expect(pool.connect(poolOwner).unstake(1))
                    .to.be.revertedWith("amount exceeds available vested amount");
            });

            it("Should allow withdrawal of rewards and additional stakes during lock period", async function () {
                const { pool, token, poolOwner } = await loadFixture(deployFixture);
                // additional stake
                await token.connect(poolOwner).approve(pool, BigInt(200_000) * BigInt(10 ** 18));
                await pool.connect(poolOwner).stake(BigInt(200_000) * BigInt(10 ** 18));
                const availableAfterStake = await pool.getAvailableSelfStake();

                await hre.network.provider.send("hardhat_setBalance", [
                    token.target,
                    "0x10000000000000000000000"
                ]);
                await hre.network.provider.request({
                    method: "hardhat_impersonateAccount",
                    params: [token.target],
                });

                const tokenSigner = await hre.ethers.getSigner(token.target.toString());
                await pool.connect(tokenSigner).replenish(BigInt(50_000) * BigInt(10 ** 18));

                await hre.network.provider.request({
                    method: "hardhat_stopImpersonatingAccount",
                    params: [token.target],
                });

                // actual available after rewards
                const actualAvailable = await pool.getAvailableSelfStake();
                // available increased after rewards
                expect(actualAvailable).to.be.gt(availableAfterStake);
                // all selfStake part besides 1_000_000 should be available
                const selfStake = await pool.currentStake(poolOwner.address);
                expect(actualAvailable).to.be.closeTo(selfStake - BigInt(1_000_000) * BigInt(10 ** 18), BigInt(1));
                // attempting to withdraw part of available amount
                const withdrawAmount = actualAvailable / BigInt(2);
                await expect(pool.connect(poolOwner).unstake(withdrawAmount))
                    .to.emit(pool, "Unstaked")
                    .withArgs(poolOwner.address, withdrawAmount);

                // checking remaining available amount
                const remainingAvailable = await pool.getAvailableSelfStake();
                expect(remainingAvailable).to.be.lt(actualAvailable);
            });
            it("Correect available unstakes with several delegators", async function () {
                const { pool, token, poolOwner,  delegator1,  delegator2,  owner } = await loadFixture(deployFixture);

                // make stakes
                const stakeAmount = ethers.parseEther("20137")
                await token.transfer(delegator1.address, stakeAmount);
                await token.connect(delegator1).approve(pool.target, stakeAmount);
                await pool.connect(delegator1).stake(stakeAmount);
                const stakeAmount2 = ethers.parseEther("10137")
                await token.transfer(delegator2.address, stakeAmount2);
                await token.connect(delegator2).approve(pool.target, stakeAmount2);
                await pool.connect(delegator2).stake(stakeAmount2);

                // distribute some rewards
                await mine(BLOCKS_PER_DAY * 200);
                await token.rewardDistribution();

                // make more stakes
                await token.transfer(delegator1.address, stakeAmount);
                await token.connect(delegator1).approve(pool.target, stakeAmount);
                await pool.connect(delegator1).stake(stakeAmount);
                await token.transfer(delegator2.address, stakeAmount2);
                await token.connect(delegator2).approve(pool.target, stakeAmount2);
                await pool.connect(delegator2).stake(stakeAmount2);

                // distribute more rewards
                await mine(BLOCKS_PER_DAY * 200);
                await token.rewardDistribution();

                // actual available after rewards
                const actualAvailable = await pool.getAvailableSelfStake();
                // all selfStake part besides 1_000_000 should be available
                const selfStake = await pool.currentStake(poolOwner.address);
                expect(actualAvailable).to.be.closeTo(selfStake - BigInt(1_000_000) * BigInt(10 ** 18), BigInt(1));
                // attempting to withdraw part of available amount
                const withdrawAmount = actualAvailable + BigInt(1000)  * BigInt(10 ** 18);
                await expect(pool.connect(poolOwner).unstake(withdrawAmount))
                    .to.be.revertedWith("amount exceeds available vested amount");
                await expect(pool.connect(poolOwner).unstake(actualAvailable))
                    .to.emit(pool, "Unstaked")
                    .withArgs(poolOwner.address, actualAvailable);

                // checking remaining available amount
                const remainingAvailable = await pool.getAvailableSelfStake();
                expect(remainingAvailable).to.be.closeTo(0, 2);
            });
        });

        describe("Vesting Period", function () {
            it("Should calculate correct daily vesting rate", async function () {
                const { pool } = await loadFixture(deployFixture);

                // just after lock period
                await mine(BLOCKS_PER_DAY * (MIN_LOCK_PERIOD_DAYS + 1));

                const totalAmount = BigInt(1_000_000) * BigInt(10 ** 18);
                const expectedDailyRate = totalAmount / BigInt(MIN_VESTING_PERIOD_DAYS);

                const actualRate = await pool.getDailyVestingRate();
                expect(actualRate).to.equal(expectedDailyRate);
            });

            it("Should vest linearly during vesting period", async function () {
                const { pool } = await loadFixture(deployFixture);

                // start of vesting
                await mine(BLOCKS_PER_DAY * MIN_LOCK_PERIOD_DAYS);

                // 25% through vesting period
                const quarterVesting = Math.floor(MIN_VESTING_PERIOD_DAYS * 0.25);
                await mine(BLOCKS_PER_DAY * quarterVesting);

                const availableAt25 = await pool.getAvailableSelfStake();
                const expectedAt25 = BigInt(1_000_000) * BigInt(10 ** 18) *
                    BigInt(BLOCKS_PER_DAY) * BigInt(quarterVesting) /
                    BigInt(BLOCKS_PER_DAY * MIN_VESTING_PERIOD_DAYS);

                expect(availableAt25).to.be.closeTo(
                    BigInt(expectedAt25),
                    BigInt(5000) * BigInt(10 ** 18)
                );
            });
            it("Should allow withdrawal of full vested amount in multiple transactions", async function () {
                const { pool, poolOwner } = await loadFixture(deployFixture);

                // Move to 60% vesting
                await mine(BLOCKS_PER_DAY * MIN_LOCK_PERIOD_DAYS);
                await mine(BLOCKS_PER_DAY * Math.floor(MIN_VESTING_PERIOD_DAYS * 0.6));

                const initialAvailable = await pool.getAvailableSelfStake();
                const expectedAvailable = (BigInt(1_000_000) * BigInt(10 ** 18) * BigInt(60)) / BigInt(100);
                expect(initialAvailable).to.be.closeTo(
                    expectedAvailable,
                    BigInt(5000) * BigInt(10 ** 18)
                );

                // Withdraw in three parts
                const withdrawal1 = initialAvailable / BigInt(3);
                const withdrawal2 = initialAvailable / BigInt(3);
                const withdrawal3 = initialAvailable / BigInt(3);

                await pool.connect(poolOwner).unstake(withdrawal1);
                await pool.connect(poolOwner).unstake(withdrawal2);
                await pool.connect(poolOwner).unstake(withdrawal3);

                // Verify final state
                const finalSelfStake = await pool.currentStake(poolOwner);
                expect(finalSelfStake).to.be.closeTo(
                    BigInt(1_000_000) * BigInt(10 ** 18) - initialAvailable,
                    BigInt(5000) * BigInt(10 ** 18)
                );
            });

            it("Should handle multiple partial withdrawals during vesting", async function () {
                const { pool, poolOwner } = await loadFixture(deployFixture);
                const initialSelfStake = await pool.initialSelfStakeAmount();
                const initialStake = await pool.currentStake(poolOwner);

                await mine(BLOCKS_PER_DAY * MIN_LOCK_PERIOD_DAYS);
                const vestingStartBlock = await ethers.provider.getBlockNumber();

                const halfVesting = Math.floor(MIN_VESTING_PERIOD_DAYS * 0.5);
                await mine(BLOCKS_PER_DAY * halfVesting);

                const firstAvailable = await pool.getAvailableSelfStake();
                const firstWithdrawal = firstAvailable / BigInt(2);

                await pool.connect(poolOwner).unstake(firstWithdrawal);

                await mine(BLOCKS_PER_DAY * Math.floor(MIN_VESTING_PERIOD_DAYS * 0.25));
                const currentBlock = await ethers.provider.getBlockNumber();
                const vestedBlocks = currentBlock - vestingStartBlock;
                const vestingDuration = BLOCKS_PER_DAY * MIN_VESTING_PERIOD_DAYS;

                const stakeAfterFirstWithdrawal = await pool.currentStake(poolOwner);

                const vestedAmount = (initialSelfStake * BigInt(vestedBlocks)) / BigInt(vestingDuration);
                const expectedAvailable = stakeAfterFirstWithdrawal + vestedAmount - initialSelfStake;

                const actualAvailable = await pool.getAvailableSelfStake();
                expect(actualAvailable).to.be.closeTo(
                    expectedAvailable,
                    BigInt(10000) * BigInt(10 ** 18)
                );

                await pool.connect(poolOwner).unstake(actualAvailable);

                const finalStake = await pool.currentStake(poolOwner);
                const expectedFinalStake = stakeAfterFirstWithdrawal - actualAvailable;
                expect(finalStake).to.be.closeTo(
                    expectedFinalStake,
                    BigInt(1000) * BigInt(10 ** 18)
                );
            });
            it("Should properly account for additional stake after partial withdrawal", async function () {
                const { pool, poolOwner, token } = await loadFixture(deployFixture);

                // 30% into vesting period
                await mine(BLOCKS_PER_DAY * MIN_LOCK_PERIOD_DAYS);
                await mine(BLOCKS_PER_DAY * Math.floor(MIN_VESTING_PERIOD_DAYS * 0.3));

                // initial states
                const initialAvailable = await pool.getAvailableSelfStake();
                const initialTotalStake = await pool.currentStake(poolOwner);
                // console.log("Initial available:", ethers.formatEther(initialAvailable), "MAT");
                // console.log("Initial total stake:", ethers.formatEther(initialTotalStake), "MAT");
                // console.log("Initial total withdrawn:", ethers.formatEther(await pool.totalWithdrawnSelfStake()), "MAT");
                // console.log("Initial self stake amount:", ethers.formatEther(await pool.initialSelfStakeAmount()), "MAT");

                // withdrawing half of available
                const withdrawAmount = initialAvailable / BigInt(2);
                // console.log("Withdrawing:", ethers.formatEther(withdrawAmount), "MAT");
                await pool.connect(poolOwner).unstake(withdrawAmount);

                // const stakeAfterWithdraw = await pool.currentStake(poolOwner);
                // const availableAfterWithdraw = await pool.getAvailableSelfStake();
                // const totalWithdrawn = await pool.totalWithdrawnSelfStake();
                // console.log("Total stake after withdraw:", ethers.formatEther(stakeAfterWithdraw), "MAT");
                // console.log("Available after withdraw:", ethers.formatEther(availableAfterWithdraw), "MAT");
                // console.log("Total withdrawn:", ethers.formatEther(totalWithdrawn), "MAT");

                // adding new stake (more than was withdrawn)
                const newStakeAmount = withdrawAmount * BigInt(2);
                // console.log("Adding new stake:", ethers.formatEther(newStakeAmount), "MAT");
                await token.connect(poolOwner).approve(pool, newStakeAmount);
                await pool.connect(poolOwner).stake(newStakeAmount);

                const finalStake = await pool.currentStake(poolOwner);
                const availableAfterNewStake = await pool.getAvailableSelfStake();
                // console.log("\n=== FINAL STATE ===");
                // console.log("Final total stake:", ethers.formatEther(finalStake), "MAT");
                // console.log("Available after new stake:", ethers.formatEther(availableAfterNewStake), "MAT");

                const expectedMinimumAvailable = initialAvailable - withdrawAmount + newStakeAmount;
                // console.log("Expected minimum available:", ethers.formatEther(expectedMinimumAvailable), "MAT");

                expect(availableAfterNewStake).to.be.gte(expectedMinimumAvailable);
            });
        });
        describe("Underflow Prevention in getAvailableSelfStake", function () {
            it("Should not underflow when partially withdrawing during vesting period", async function () {
                const { pool, poolOwner } = await loadFixture(deployFixture);
                await mine(BLOCKS_PER_DAY * MIN_LOCK_PERIOD_DAYS);
                await mine(BLOCKS_PER_DAY * Math.floor(MIN_VESTING_PERIOD_DAYS * 0.3));
                const availableAt30Percent = await pool.getAvailableSelfStake();

                const withdrawAmount = (availableAt30Percent * BigInt(90)) / BigInt(100);
                await pool.connect(poolOwner).unstake(withdrawAmount);

                const stakeAfterWithdrawal = await pool.currentStake(poolOwner);

                // another 10% into vesting period (now at 40% total)
                await mine(BLOCKS_PER_DAY * Math.floor(MIN_VESTING_PERIOD_DAYS * 0.1));

                const availableAt40Percent = await pool.getAvailableSelfStake();

                // it should be: (40% vested of initialSelfStakeAmount) - already withdrawn amount
                const initialSelfStakeAmount = await pool.initialSelfStakeAmount();
                const expectedVestedTotal = (initialSelfStakeAmount * BigInt(40)) / BigInt(100);
                const expectedAvailable = stakeAfterWithdrawal > (initialSelfStakeAmount - expectedVestedTotal)
                    ? stakeAfterWithdrawal - (initialSelfStakeAmount - expectedVestedTotal)
                    : BigInt(0);


                expect(availableAt40Percent).to.be.closeTo(
                    expectedAvailable,
                    BigInt(5000) * BigInt(10 ** 18) // Tolerance for block timing differences
                );

                if (availableAt40Percent > 0) {
                    await expect(pool.connect(poolOwner).unstake(availableAt40Percent))
                        .to.emit(pool, "Unstaked")
                        .withArgs(poolOwner.address, availableAt40Percent);
                }
            });

            it("Should handle near-complete withdrawal during vesting without underflow", async function () {
                const { pool, poolOwner } = await loadFixture(deployFixture);
                await mine(BLOCKS_PER_DAY * MIN_LOCK_PERIOD_DAYS);
                await mine(BLOCKS_PER_DAY * Math.floor(MIN_VESTING_PERIOD_DAYS * 0.5));
                const availableAt50Percent = await pool.getAvailableSelfStake();

                const withdrawAmount = (availableAt50Percent * BigInt(99)) / BigInt(100);
                await pool.connect(poolOwner).unstake(withdrawAmount);

                // a little further into vesting (51%)
                await mine(BLOCKS_PER_DAY * Math.floor(MIN_VESTING_PERIOD_DAYS * 0.01));

                // selfStake + small_new_vested_amount < initialSelfStakeAmount
                const availableAt51Percent = await pool.getAvailableSelfStake();

                if (availableAt51Percent > 0) {
                    await expect(pool.connect(poolOwner).unstake(availableAt51Percent))
                        .to.emit(pool, "Unstaked")
                        .withArgs(poolOwner.address, availableAt51Percent);
                }

                const finalStake = await pool.currentStake(poolOwner);
                const expectedFinalStake = BigInt(1_000_000) * BigInt(10 ** 18) - withdrawAmount - availableAt51Percent;

                expect(finalStake).to.be.closeTo(
                    expectedFinalStake,
                    BigInt(1000) * BigInt(10 ** 18)
                );
            });

            it("Should return 0 when available amount would be negative", async function () {
                const { pool, poolOwner } = await loadFixture(deployFixture);
                await mine(BLOCKS_PER_DAY * MIN_LOCK_PERIOD_DAYS);
                await mine(BLOCKS_PER_DAY * Math.floor(MIN_VESTING_PERIOD_DAYS * 0.2));
                const availableAmount = await pool.getAvailableSelfStake();
                await pool.connect(poolOwner).unstake(availableAmount);

                // proceed again only 1% more into vesting
                await mine(BLOCKS_PER_DAY * Math.floor(MIN_VESTING_PERIOD_DAYS * 0.01));
                const currentAvailable = await pool.getAvailableSelfStake();
                expect(currentAvailable).to.be.gte(0); // available shouldn't underflow

                const initialSelfStakeAmount = await pool.initialSelfStakeAmount();
                const currentSelfStake = await pool.currentStake(poolOwner);
                const vestedPercent = BigInt(21); // 20% + 1%
                const vestedAmount = (initialSelfStakeAmount * vestedPercent) / BigInt(100);
                if (currentSelfStake + vestedAmount < initialSelfStakeAmount) {
                    expect(currentAvailable).to.equal(0);
                }
            });
            it("Should handle extreme underflow scenario", async function () {
                const { pool, poolOwner } = await loadFixture(deployFixture);
                const initialSelfStakeAmount = await pool.initialSelfStakeAmount();
                // console.log("Initial self-stake amount:", ethers.formatEther(initialSelfStakeAmount), "MAT");

                await mine(BLOCKS_PER_DAY * MIN_LOCK_PERIOD_DAYS);

                await mine(BLOCKS_PER_DAY * Math.floor(MIN_VESTING_PERIOD_DAYS * 0.2));
                const availableAmount = await pool.getAvailableSelfStake();
                // console.log("Available at 20% vesting:", ethers.formatEther(availableAmount), "MAT");

                // Withdraw all available
                await pool.connect(poolOwner).unstake(availableAmount);
                const selfStakeAfterWithdrawal = await pool.currentStake(poolOwner);
                // console.log("Self-stake after withdrawal:", ethers.formatEther(selfStakeAfterWithdrawal), "MAT");

                // move small additional vesting - just a few blocks
                await mine(100);

                const smallVestedBlocks = 100;
                const totalVestingBlocks = BLOCKS_PER_DAY * MIN_VESTING_PERIOD_DAYS;
                const tinyVestingPercent = (BigInt(smallVestedBlocks) * BigInt(100)) / BigInt(totalVestingBlocks);
                // console.log("Tiny additional vesting:", tinyVestingPercent.toString(), "%");

                // check tiny additional vested amount
                const additionalVested = (initialSelfStakeAmount * BigInt(smallVestedBlocks)) / BigInt(totalVestingBlocks);
                // console.log("Additional vested amount:", ethers.formatEther(additionalVested), "MAT");

                // // check if original legacy code would underflow
                // const wouldUnderflow = selfStakeAfterWithdrawal + additionalVested < initialSelfStakeAmount;
                // if (wouldUnderflow) {
                //     console.log("Original formula (if no underflow protection):");
                //     console.log(`  ${ethers.formatEther(selfStakeAfterWithdrawal)} + ${ethers.formatEther(additionalVested)} - ${ethers.formatEther(initialSelfStakeAmount)} = UNDERFLOW ERROR`);
                // }

                // result from currently fixed function with underflow protection
                const fixedResult = await pool.getAvailableSelfStake();
                // console.log("\n=== FIXED RESULT ===");
                // console.log("Available with fixed formula:", ethers.formatEther(fixedResult), "MAT");

                // EXPECTATION: We should get approximately the small additional vested amount
                expect(fixedResult).to.be.closeTo(additionalVested, BigInt(1e17)); // Allow ~0.1 MAT difference

                // important: confirm we can withdraw this amount without error
                if (fixedResult > 0) {
                    await expect(pool.connect(poolOwner).unstake(fixedResult))
                        .to.emit(pool, "Unstaked")
                        .withArgs(poolOwner.address, fixedResult);
                }
            });
        });
        describe("Daily Vesting Rate", function () {
            it("Should return 0 during lock period", async function () {
                const { pool } = await loadFixture(deployFixture);
                const rate = await pool.getDailyVestingRate();
                expect(rate).to.equal(0);
                await mine(BLOCKS_PER_DAY * (MIN_LOCK_PERIOD_DAYS - 1));
                const rateBeforeLockEnds = await pool.getDailyVestingRate();
                expect(rateBeforeLockEnds).to.equal(0);
            });

            it("Should return constant rate during vesting period regardless of withdrawals", async function () {
                const { pool, poolOwner } = await loadFixture(deployFixture);
                await mine(BLOCKS_PER_DAY * MIN_LOCK_PERIOD_DAYS);
                const initialRate = await pool.getDailyVestingRate();
                // console.log("Initial daily rate:", ethers.formatEther(initialRate), "MAT/day");
                // expected: 1M tokens over 1095 days ≈ 913.24 tokens per day
                const expectedDailyRate = (BigInt(1_000_000) * BigInt(10 ** 18)) / BigInt(MIN_VESTING_PERIOD_DAYS);
                // console.log("Expected daily rate:", ethers.formatEther(expectedDailyRate), "MAT/day");
                expect(initialRate).to.equal(expectedDailyRate);
                // moving to 50% vesting and withdraw some tokens
                await mine(BLOCKS_PER_DAY * Math.floor(MIN_VESTING_PERIOD_DAYS * 0.5));
                const available = await pool.getAvailableSelfStake();
                await pool.connect(poolOwner).unstake(available / BigInt(2));
                // rate should remain the same after withdrawal
                const rateAfterWithdrawal = await pool.getDailyVestingRate();
                // console.log("Rate after withdrawal:", ethers.formatEther(rateAfterWithdrawal), "MAT/day");
                expect(rateAfterWithdrawal).to.equal(expectedDailyRate);
            });

            it("Should maintain same rate when additional stakes are made", async function () {
                const { pool, poolOwner, token } = await loadFixture(deployFixture);
                await mine(BLOCKS_PER_DAY * MIN_LOCK_PERIOD_DAYS);
                await mine(BLOCKS_PER_DAY * Math.floor(MIN_VESTING_PERIOD_DAYS * 0.5));
                const initialRate = await pool.getDailyVestingRate();
                const additionalStake = BigInt(500_000) * BigInt(10 ** 18);
                await token.connect(poolOwner).approve(pool, additionalStake);
                await pool.connect(poolOwner).stake(additionalStake);
                const rateAfterAdditionalStake = await pool.getDailyVestingRate();
                expect(rateAfterAdditionalStake).to.equal(initialRate);
            });

            it("Should return 0 after vesting period ends", async function () {
                const { pool } = await loadFixture(deployFixture);
                await mine(BLOCKS_PER_DAY * (MIN_LOCK_PERIOD_DAYS + MIN_VESTING_PERIOD_DAYS + 1));
                const rateAfterVesting = await pool.getDailyVestingRate();
                expect(rateAfterVesting).to.equal(0);
            });
        });

        describe("Post-Vesting Period", function () {
            it("Should allow full withdrawal after complete vesting", async function () {
                const { pool, poolOwner } = await loadFixture(deployFixture);
                await mine(BLOCKS_PER_DAY * MIN_LOCK_PERIOD_DAYS);
                await mine(BLOCKS_PER_DAY * MIN_VESTING_PERIOD_DAYS);
                const fullAmount = await pool.currentStake(poolOwner);
                await expect(pool.connect(poolOwner).unstake(fullAmount))
                    .to.emit(pool, "Unstaked")
                    .withArgs(poolOwner.address, fullAmount);

                expect(await pool.currentStake(poolOwner)).to.equal(0);
            });

            it("Should handle additional stakes after vesting period", async function () {
                const { pool, poolOwner, token } = await loadFixture(deployFixture);

                const initialSelfStakeAmount = await pool.initialSelfStakeAmount();
                const initialStake = await pool.currentStake(poolOwner);

                await mine(BLOCKS_PER_DAY * (MIN_LOCK_PERIOD_DAYS + MIN_VESTING_PERIOD_DAYS));

                const availableBeforeAddingMore = await pool.getAvailableSelfStake();
                expect(availableBeforeAddingMore).to.equal(initialStake);

                // Add more stake
                const additionalStake = BigInt(500_000) * BigInt(10 ** 18);
                await token.connect(poolOwner).approve(pool, additionalStake);
                await pool.connect(poolOwner).stake(additionalStake);

                const finalStake = await pool.currentStake(poolOwner);
                expect(finalStake).to.equal(initialStake + additionalStake);

                // After full vesting + additional stake, everything should be available
                const available = await pool.getAvailableSelfStake();
                expect(available).to.equal(finalStake);
            });
        });

        describe("Edge Cases and Security", function () {
            it("Should handle zero stake edge case", async function () {
                const { pool, poolOwner } = await loadFixture(deployFixture);
                await mine(BLOCKS_PER_DAY * (MIN_LOCK_PERIOD_DAYS + MIN_VESTING_PERIOD_DAYS));
                const fullAmount = await pool.currentStake(poolOwner);
                await pool.connect(poolOwner).unstake(fullAmount);
                expect(await pool.getAvailableSelfStake()).to.equal(0);
                expect(await pool.getDailyVestingRate()).to.equal(0);
            });

            it("Should prevent non-owner from accessing locked stake", async function () {
                const { pool, delegator1 } = await loadFixture(deployFixture);
                await mine(BLOCKS_PER_DAY * (MIN_LOCK_PERIOD_DAYS + MIN_VESTING_PERIOD_DAYS));
                await expect(pool.connect(delegator1).unstake(BigInt(1_000_000) * BigInt(10 ** 18)))
                    .to.be.revertedWith("amount bigger than stake");
            });

            it("Should track withdrawals correctly over time", async function () {
                const { pool, poolOwner } = await loadFixture(deployFixture);

                // 75% through vesting after lock
                await mine(BLOCKS_PER_DAY * MIN_LOCK_PERIOD_DAYS);
                await mine(BLOCKS_PER_DAY * Math.floor(MIN_VESTING_PERIOD_DAYS * 0.75));

                const initialSelfStake = await pool.currentStake(poolOwner);
                const available = await pool.getAvailableSelfStake();
                const firstWithdrawal = available / BigInt(2);

                // First withdrawal
                await pool.connect(poolOwner).unstake(firstWithdrawal);
                const afterFirstWithdrawal = await pool.currentStake(poolOwner);
                expect(afterFirstWithdrawal).to.equal(initialSelfStake - firstWithdrawal);

                await mine(BLOCKS_PER_DAY * 30);

                const newAvailable = await pool.getAvailableSelfStake();
                await pool.connect(poolOwner).unstake(newAvailable);

                // Verify final selfStake after all withdrawals
                const finalSelfStake = await pool.currentStake(poolOwner);
                expect(finalSelfStake).to.equal(initialSelfStake - (firstWithdrawal + newAvailable));
            });
            it("Should handle zero initial stake after complete withdrawal", async function () {
                const { pool, poolOwner, token } = await loadFixture(deployFixture);

                // Fast forward to post-vesting period
                await mine(BLOCKS_PER_DAY * MIN_LOCK_PERIOD_DAYS);
                await mine(BLOCKS_PER_DAY * MIN_VESTING_PERIOD_DAYS);

                const initialSelfStakeAmount = await pool.initialSelfStakeAmount();
                const initialStake = await pool.currentStake(poolOwner);

                await pool.connect(poolOwner).unstake(initialStake);

                const stakeAfterWithdrawal = await pool.currentStake(poolOwner);
                const availableAfterWithdrawal = await pool.getAvailableSelfStake();
                const isActiveAfterWithdrawal = await pool.active();

                expect(stakeAfterWithdrawal).to.equal(0);
                expect(availableAfterWithdrawal).to.equal(0);
                expect(isActiveAfterWithdrawal).to.be.false;

                // add new stake
                const newStakeAmount = BigInt(500_000) * BigInt(10 ** 18);
                await token.connect(poolOwner).approve(pool, newStakeAmount);
                await pool.connect(poolOwner).stake(newStakeAmount);

                const finalStake = await pool.currentStake(poolOwner);
                const finalAvailable = await pool.getAvailableSelfStake();
                const isActiveAfterNewStake = await pool.active();

                // all new stake should be immediately available
                expect(finalStake).to.equal(newStakeAmount);
                expect(finalAvailable).to.equal(newStakeAmount);

                if (newStakeAmount >= BigInt(1_000_000) * BigInt(10 ** 18)) {
                    expect(isActiveAfterNewStake).to.be.true;
                } else {
                    expect(isActiveAfterNewStake).to.be.false;
                }
            });
        });
    });
});