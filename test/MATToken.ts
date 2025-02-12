import {
    loadFixture,
} from "@nomicfoundation/hardhat-toolbox/network-helpers";
import { expect } from "chai";
import hre from "hardhat";
const { ethers, upgrades } = require("hardhat");
import { MATToken, StakingPoolFactory, PoolOwnership, StakingPool } from "../typechain-types";
import { lock } from "ethers";
const { mine } = require("@nomicfoundation/hardhat-network-helpers");

describe("MATToken", function () {
    const lockPeriodDays = 730; // 2 years
    const vestingPeriodDays = 1095; // 3 year

    // We define a fixture to reuse the same setup in every test.
    // We use loadFixture to run this setup once, snapshot that state,
    // and reset Hardhat Network to that snapshot in every test.
    async function deployFixture() {

        // Contracts are deployed using the first signer/account by default
        const [owner, otherAccount, poolOwner1, poolOwner2, delegator, ...otherAccounts] = await ethers.getSigners();

        // token creation
        const MATTokenFactory = await ethers.getContractFactory("MATToken");
        const token = (await MATTokenFactory.deploy()) as MATToken;
        await token.waitForDeployment();
        // Pool beacon creation
        const StakingPool = await ethers.getContractFactory("StakingPool");
        const beacon = await upgrades.deployBeacon(StakingPool);
        await beacon.waitForDeployment();
        // console.log("Beacon deployed to:", await beacon.getAddress());


        // pool factory creation
        const StakingPoolFactoryFactory =
            await ethers.getContractFactory("StakingPoolFactory");
        const poolFactory = (await StakingPoolFactoryFactory.deploy()) as StakingPoolFactory;
        await poolFactory.waitForDeployment();
        // contracts initialization
        await token.initialize("MATToken", "MAT", owner, poolFactory);
        await poolFactory.initialize(token.getAddress(), beacon.getAddress());
        const PoolOwnershipFactory =
            await ethers.getContractFactory("PoolOwnership");
        const poolOwnership =
            PoolOwnershipFactory.attach(await poolFactory.ownershipNFT()) as PoolOwnership;

        return {
            token,
            poolFactory,
            poolOwnership,
            owner,
            otherAccount,
            poolOwner1,
            poolOwner2,
            delegator,
            otherAccounts
        };
    }

    describe("Deployment", function () {
        it("Should set the right owner", async function () {
            const { token, owner } = await loadFixture(deployFixture);

            expect(await token.owner()).to.equal(owner.address);
        });

    });

    describe("Initialization", function () {
        it("Should initialize with correct parameters", async function () {
            const { token, owner, poolFactory } = await loadFixture(deployFixture);

            expect(await token.name()).to.equal("MATToken");
            expect(await token.symbol()).to.equal("MAT");
            expect(await token.owner()).to.equal(owner.address);
            expect(await token.balanceOf(owner.address)).to.equal(BigInt(40_000_000) * BigInt(10 ** 18));
            expect(await token.poolFactory()).to.equal(await poolFactory.getAddress());

            // Since poolFactory.initialize() happens after token initialization,
            // _lastRewardDistributionBlock will be lower than current block
            const currentBlock = await ethers.provider.getBlockNumber();
            const lastDistributionBlock = await token._lastRewardDistributionBlock();
            expect(lastDistributionBlock).to.be.lessThan(currentBlock);
            expect(BigInt(currentBlock) - BigInt(lastDistributionBlock)).to.equal(1); // Only one tx after initialization
        });

        it("Should not allow reinitialization", async function () {
            const { token, owner, poolFactory } = await loadFixture(deployFixture);

            await expect(token.initialize("NewToken", "NEW", owner, poolFactory))
                .to.be.reverted;
        });
    });

    describe("Pool Management", function () {
        async function createPool(token: MATToken, poolFactory: StakingPoolFactory, owner: any) {
            const factoryAddress = await poolFactory.getAddress();
            await token.transfer(owner.address, BigInt(1_100_000) * BigInt(10 ** 18));
            await token.connect(owner).approve(factoryAddress, BigInt(1_000_000) * BigInt(10 ** 18));
            const mintTx = await poolFactory.connect(owner).mintPool(owner.address, "", lockPeriodDays, vestingPeriodDays);
            const mintReceipt = await mintTx.wait();
            const poolAddress = ethers.getAddress(
                "0x" + BigInt(mintReceipt?.logs[4].data!).toString(16).padStart(40, '0')
            );
            const StakingPoolFactory = await hre.ethers.getContractFactory("StakingPool");
            return StakingPoolFactory.attach(poolAddress) as StakingPool;
        }

        it("Should register new pools correctly", async function () {
            const { token, poolFactory, poolOwner1 } = await loadFixture(deployFixture);

            await token.transfer(poolOwner1.address, BigInt(1_100_000) * BigInt(10 ** 18));
            await token.connect(poolOwner1).approve(poolFactory.target, BigInt(1_000_000) * BigInt(10 ** 18));

            const mintTx = await poolFactory.connect(poolOwner1).mintPool(poolOwner1.address, "", lockPeriodDays, vestingPeriodDays);
            const mintReceipt = await mintTx.wait();

            const poolAddress = ethers.getAddress(
                "0x" + BigInt(mintReceipt?.logs[4].data!).toString(16).padStart(40, '0')
            );

            const pool = await ethers.getContractAt("StakingPool", poolAddress);
            expect(await token._pools(0)).to.equal(poolAddress);
        });

        it("Should enforce MAX_POOL_NUMBER limit", async function () {
            const { token, poolFactory, poolOwner1, poolOwner2, otherAccounts } = await loadFixture(deployFixture);
            const maxPools = await token.MAX_POOL_NUMBER();

            await createPool(token, poolFactory, poolOwner1);  // 1st pool
            await createPool(token, poolFactory, poolOwner2);  // 2nd pool

            // Create remaining pools using otherAccounts
            for (let i = 0; i < Number(maxPools) - 2; i++) {
                if (otherAccounts[i]) {
                    await createPool(token, poolFactory, otherAccounts[i]);
                }
            }

            // Try to create one more pool
            if (otherAccounts[Number(maxPools) - 1]) {
                const extraSigner = otherAccounts[Number(maxPools) - 1];
                await token.transfer(extraSigner.address, BigInt(1_100_000) * BigInt(10 ** 18));
                await token.connect(extraSigner).approve(poolFactory.target, BigInt(1_000_000) * BigInt(10 ** 18));

                // This should still work but pool won't be active in reward distribution
                await poolFactory.connect(extraSigner).mintPool(extraSigner.address, "", lockPeriodDays, vestingPeriodDays);
            }
        });
        it("Should only allow pool registration from factory", async function () {
            const { token, owner } = await loadFixture(deployFixture);

            await expect(token.registerNewPool(owner.address, owner.address))
                .to.be.revertedWith("Only pool factory");
        });
    });

    describe("Pool Registration", function () {
        it("Should be able to push to pools array", async function () {
            const { token, poolFactory, poolOwner1 } = await loadFixture(deployFixture);

            const factoryAddress = await poolFactory.getAddress();

            await hre.network.provider.send("hardhat_setBalance", [
                factoryAddress,
                "0x100000000000000000",
            ]);
            await hre.network.provider.request({
                method: "hardhat_impersonateAccount",
                params: [factoryAddress],
            });

            const factorySigner = await hre.ethers.getSigner(factoryAddress);

            await token.transfer(poolOwner1.address, BigInt(2_000_000) * BigInt(10 ** 18)); // Double MIN_POOL_SELFSTAKE to be safe

            const initialLength = await token._pools.length;

            const tx = await token.connect(factorySigner).registerNewPool(
                "0x1234567890123456789012345678901234567890", // Random valid address
                poolOwner1.address
            );

            const finalLength = await token._pools.length;

            if (finalLength > 0) {
                const firstPool = await token._pools(0);
                // console.log("First pool:", firstPool);
            }

            await hre.network.provider.request({
                method: "hardhat_stopImpersonatingAccount",
                params: [factoryAddress],
            });
        });

        it("Should revert if caller is not factory", async function () {
            const { token, poolOwner1 } = await loadFixture(deployFixture);
            await expect(
                token.connect(poolOwner1).registerNewPool(poolOwner1.address, poolOwner1.address)
            ).to.be.revertedWith("Only pool factory");
        });
    });

    describe("Dust Collection", function () {
        async function setupPoolsWithRewards(token: MATToken, poolFactory: StakingPoolFactory, accounts: any[]) {
            const pools = [];
            for (let i = 0; i < 3; i++) {
                const factoryAddress = await poolFactory.getAddress();
                await token.transfer(accounts[i].address, BigInt(1_100_000) * BigInt(10 ** 18));
                await token.connect(accounts[i]).approve(factoryAddress, BigInt(1_000_000) * BigInt(10 ** 18));
                const mintTx = await poolFactory.connect(accounts[i]).mintPool(accounts[i].address, "", lockPeriodDays, vestingPeriodDays);
                const mintReceipt = await mintTx.wait();
                const poolAddress = ethers.getAddress(
                    "0x" + BigInt(mintReceipt?.logs[4].data!).toString(16).padStart(40, '0')
                );
                const pool = await ethers.getContractAt("StakingPool", poolAddress) as StakingPool;
                pools.push(pool);
            }

            await mine(1000);

            // reward distribution to generate dust
            await token.rewardDistribution();

            return pools;
        }

        it("Should accumulate and distribute dust from integer division", async function () {
            const { token, poolFactory, poolOwner1, poolOwner2, otherAccount } = await loadFixture(deployFixture);

            const pools = await setupPoolsWithRewards(token, poolFactory, [poolOwner1, poolOwner2, otherAccount]);

            const dustAmounts = [];
            let totalDust = BigInt(0);

            for (let i = 0; i < pools.length; i++) {
                const dust = await token.poolDust(pools[i].target);
                dustAmounts.push(dust);
                totalDust += dust;
                // console.log(`Pool ${i + 1} Dust:`, ethers.formatEther(dust), "MAT");
                // Verify dust exists
                expect(dust).to.be.gt(0);
            }

            // Verify dust is distributed equally
            expect(dustAmounts[0]).to.equal(dustAmounts[1]);
            expect(dustAmounts[1]).to.equal(dustAmounts[2]);

            // console.log("Total Dust:", ethers.formatEther(totalDust), "MAT");
        });

        it("Should allow pool owners to collect dust", async function () {
            const { token, poolFactory, poolOwner1, poolOwner2, otherAccount } = await loadFixture(deployFixture);

            const pools = await setupPoolsWithRewards(token, poolFactory, [poolOwner1, poolOwner2, otherAccount]);

            const initialBalance = await token.balanceOf(poolOwner1.address);
            const dustAmount = await token.poolDust(pools[0].target);

            await token.connect(poolOwner1).collectDust(pools[0].target);

            const finalBalance = await token.balanceOf(poolOwner1.address);
            expect(finalBalance).to.equal(initialBalance + dustAmount);
            expect(await token.poolDust(pools[0].target)).to.equal(0);
        });

        it("Should only allow pool owner to collect dust", async function () {
            const { token, poolFactory, poolOwner1, poolOwner2, otherAccount } = await loadFixture(deployFixture);
            const pools = await setupPoolsWithRewards(token, poolFactory, [poolOwner1, poolOwner2, otherAccount]);
            await expect(
                token.connect(otherAccount).collectDust(pools[0].target)
            ).to.be.revertedWith("Only pool owner");
        });

        it("Should revert when collecting zero dust", async function () {
            const { token, poolFactory, poolOwner1, poolOwner2, otherAccount } = await loadFixture(deployFixture);
            const pools = await setupPoolsWithRewards(token, poolFactory, [poolOwner1, poolOwner2, otherAccount]);
            await token.connect(poolOwner1).collectDust(pools[0].target);
            await expect(
                token.connect(poolOwner1).collectDust(pools[0].target)
            ).to.be.revertedWith("No dust");
        });

        it("Should distribute dust evenly among pools", async function () {
            const { token, poolFactory, poolOwner1, poolOwner2, otherAccount } = await loadFixture(deployFixture);

            const pools = await setupPoolsWithRewards(token, poolFactory, [poolOwner1, poolOwner2, otherAccount]);

            // dust amounts for all pools
            const dustAmounts = await Promise.all(
                pools.map(pool => token.poolDust(pool.target))
            );

            // check dust amounts are equal or differ by at most 1 (due to remainder)
            const maxDiff = dustAmounts[0] - dustAmounts[dustAmounts.length - 1];
            expect(maxDiff).to.be.lte(1);
        });
    });

    describe("Halving Mechanism", function () {
        async function createPool(token: MATToken, poolFactory: StakingPoolFactory, owner: any) {
            const factoryAddress = await poolFactory.getAddress();
            await token.transfer(owner.address, BigInt(1_100_000) * BigInt(10 ** 18));
            await token.connect(owner).approve(factoryAddress, BigInt(1_000_000) * BigInt(10 ** 18));
            const mintTx = await poolFactory.connect(owner).mintPool(owner.address, "", lockPeriodDays, vestingPeriodDays);
            const mintReceipt = await mintTx.wait();
            const poolAddress = ethers.getAddress(
                "0x" + BigInt(mintReceipt?.logs[4].data!).toString(16).padStart(40, '0')
            );
            const StakingPoolFactory = await hre.ethers.getContractFactory("StakingPool");
            return StakingPoolFactory.attach(poolAddress) as StakingPool;
        }

        it("Should calculate reward distribution correctly", async function () {
            const { token, poolFactory, poolOwner1 } = await loadFixture(deployFixture);
            const pool = await createPool(token, poolFactory, poolOwner1);

            // initial state
            const initialTotalEmitted = await token.totalEmitted();
            const initialOwnerBalance = await token.balanceOf(poolOwner1.address);
            const initialPoolBalance = await token.balanceOf(pool.getAddress());
            const lastDistBlock = await token._lastRewardDistributionBlock();
            await mine(1000);

            await token.rewardDistribution();
            const finalTotalEmitted = await token.totalEmitted();
            const finalOwnerBalance = await token.balanceOf(poolOwner1.address);
            const finalPoolBalance = await token.balanceOf(pool.getAddress());
            const totalEmitted = finalTotalEmitted - initialTotalEmitted;
            const ownerReward = finalOwnerBalance - initialOwnerBalance;
            const poolReward = finalPoolBalance - initialPoolBalance;

            // console.log("\nReward Distribution Analysis:");
            // console.log("Total emitted:", ethers.formatEther(totalEmitted));
            // console.log("Owner reward:", ethers.formatEther(ownerReward));
            // console.log("Pool reward:", ethers.formatEther(poolReward));
            // console.log("Distribution ratio:", Number(ownerReward * 100n) / Number(totalEmitted), "%");

            // Verify the rewards add up to total emission
            expect(ownerReward + poolReward).closeTo(totalEmitted, 10); // Close enough
            // Verify 50-50 split between owner and pool
            expect(ownerReward).to.equal(poolReward);
        });

        it("Should verify reward distribution with multiple pools", async function () {
            const { token, poolFactory, poolOwner1, poolOwner2 } = await loadFixture(deployFixture);
            const pool1 = await createPool(token, poolFactory, poolOwner1);
            const pool2 = await createPool(token, poolFactory, poolOwner2);
            const initialState = {
                totalEmitted: await token.totalEmitted(),
                owner1Balance: await token.balanceOf(poolOwner1.address),
                owner2Balance: await token.balanceOf(poolOwner2.address),
                pool1Balance: await token.balanceOf(pool1.getAddress()),
                pool2Balance: await token.balanceOf(pool2.getAddress())
            };
            await mine(1000);
            await token.rewardDistribution();
            const rewards = {
                total: (await token.totalEmitted()) - initialState.totalEmitted,
                owner1: (await token.balanceOf(poolOwner1.address)) - initialState.owner1Balance,
                owner2: (await token.balanceOf(poolOwner2.address)) - initialState.owner2Balance,
                pool1: (await token.balanceOf(pool1.getAddress())) - initialState.pool1Balance,
                pool2: (await token.balanceOf(pool2.getAddress())) - initialState.pool2Balance
            };

            // Log analysis
            // console.log("\nMulti-Pool Distribution Analysis:");
            // console.log("Total rewards:", ethers.formatEther(rewards.total));
            Object.entries(rewards).forEach(([key, value]) => {
                // console.log(`${key}:`, ethers.formatEther(value));
            });

            // Verify equal distribution among owners and pools
            expect(rewards.owner1).to.equal(rewards.owner2);
            expect(rewards.pool1).to.equal(rewards.pool2);
            expect(rewards.total).to.equal(rewards.owner1 + rewards.owner2 + rewards.pool1 + rewards.pool2);
        });

        it("Should verify halving mechanism", async function () {
            const { token, poolFactory, poolOwner1 } = await loadFixture(deployFixture);
            const pool = await createPool(token, poolFactory, poolOwner1);
            const blocksPerHalving = await token.BLOCKS_PER_HALVING();
            const preHalvingReward = await token.getCurrentBlockReward();
            await mine(Number(blocksPerHalving));
            await token.rewardDistribution();
            // post-halving reward and verify it's exactly half
            const postHalvingReward = await token.getCurrentBlockReward();
            expect(postHalvingReward * 2n).closeTo(preHalvingReward, 10);   // Close enough
            expect(await token.currentHalvingPeriod()).to.equal(1);
        });

        it("Should verify rewards distribution through multiple halving periods", async function () {
            const { token, poolFactory, poolOwner1 } = await loadFixture(deployFixture);

            const pool = await createPool(token, poolFactory, poolOwner1);

            const maxSupply = await token.MAX_SUPPLY();
            const initialSupply = await token.totalEmitted();
            const blocksPerHalving = await token.BLOCKS_PER_HALVING();

            let previousRewardsInPeriod = BigInt(0);
            let currentSupply = initialSupply;

            // first 6 halving periods
            for (let i = 0; i < 6; i++) {
                const supplyBeforePeriod = currentSupply;

                // jumping directly to first halving phase
                await mine(Number(blocksPerHalving));
                await token.rewardDistribution();

                currentSupply = await token.totalEmitted();
                const currentHalvingPeriod = await token.currentHalvingPeriod();
                const rewardsInPeriod = currentSupply - supplyBeforePeriod;

                // console.log(`\nHalving Period ${i + 1}:`);
                // console.log(`Total Supply: ${ethers.formatEther(currentSupply)} MAT`);
                // console.log(`Rewards in Period: ${ethers.formatEther(rewardsInPeriod)} MAT`);

                // Verify halving period
                expect(currentHalvingPeriod).to.equal(i + 1);

                // Verify rewards are halved each period
                if (previousRewardsInPeriod > 0) {
                    const expectedReward = previousRewardsInPeriod / 2n;
                    // console.log(`Previous Period Rewards: ${ethers.formatEther(previousRewardsInPeriod)} MAT`);
                    // console.log(`Expected This Period: ${ethers.formatEther(expectedReward)} MAT`);

                    // Allow 1% tolerance for rounding differences
                    const difference = rewardsInPeriod > expectedReward ?
                        rewardsInPeriod - expectedReward :
                        expectedReward - rewardsInPeriod;
                    const tolerance = expectedReward / 100n; // 1%

                    expect(difference).to.be.lte(tolerance,
                        `Rewards not halved correctly. Difference: ${ethers.formatEther(difference)} MAT`);
                }

                // Verify we're still under max supply
                expect(currentSupply).to.be.lt(maxSupply);

                previousRewardsInPeriod = rewardsInPeriod;
            }

            // Verify total rewards distributed
            const totalRewardsDistributed = currentSupply - initialSupply;
            // console.log(`\nTotal Rewards Distributed: ${ethers.formatEther(totalRewardsDistributed)} MAT`);

            // After 6 halvings, we should have distributed approximately:
            // 15M + 7.5M + 3.75M + 1.875M + 0.9375M + 0.46875M ≈ 29.53125M MAT
            const expectedMinRewards = BigInt(29_000_000) * BigInt(1e18);
            const expectedMaxRewards = BigInt(30_000_000) * BigInt(1e18);

            expect(totalRewardsDistributed).to.be.gt(expectedMinRewards);
            expect(totalRewardsDistributed).to.be.lt(expectedMaxRewards);
        });
    });
});
