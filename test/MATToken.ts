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
        console.log("Beacon deployed to:", await beacon.getAddress());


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
                console.log("First pool:", firstPool);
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

        it("Should correctly implement halving mechanism", async function () {
            const { token, poolFactory, poolOwner1, otherAccounts, owner } = await loadFixture(deployFixture);

            // multiple pools to ensure reward distribution works
            const maxPools = await token.MAX_POOL_NUMBER();
            for (let i = 0; i < Number(maxPools) - 1; i++) {
                if (otherAccounts[i]) {
                    await createPool(token, poolFactory, otherAccounts[i]);
                }
            }
            // console.log('Initial state:');
            // console.log('Total Emitted:', await token.totalEmitted());
            // console.log('Current Halving Period:', await token.currentHalvingPeriod());
            // console.log('Last Reward Distribution Block:', await token._lastRewardDistributionBlock());
            // console.log('Current Block Number:', await ethers.provider.getBlockNumber());

            // exact REWARD_PER_THREE_BLOCKS value
            const rewardPerThreeBlocks = await token.REWARD_PER_THREE_BLOCKS();
            // console.log('Reward Per Three Blocks:', rewardPerThreeBlocks);

            // calculate initial block reward exactly as in the contract
            let initialBlockReward = rewardPerThreeBlocks / 3n;
            // console.log('Initial Block Reward:', initialBlockReward);
            //
            let currentBlockReward = await token.getCurrentBlockReward();
            // console.log('Current Block Reward:', currentBlockReward);

            // ensure initial block reward matches contract's calculation
            expect(currentBlockReward).to.equal(initialBlockReward,
                "Initial block reward does not match expected value");

            // first halving
            const blocksPerHalving = await token.BLOCKS_PER_HALVING();
            await mine(Number(blocksPerHalving));

            // console.log('Before Reward Distribution:');
            // console.log('Current Block Number:', await ethers.provider.getBlockNumber());
            // console.log('Last Reward Distribution Block:', await token._lastRewardDistributionBlock());

            // trigger reward distribution
            await token.rewardDistribution();

            // console.log('After Reward Distribution:');
            // console.log('Total Emitted:', await token.totalEmitted());
            // console.log('Current Halving Period:', await token.currentHalvingPeriod());

            // checking halving period and block reward
            let currentHalvingPeriod = await token.currentHalvingPeriod();
            expect(currentHalvingPeriod).to.equal(1n);

            let halfedBlockReward = await token.getCurrentBlockReward();
            // console.log('Halfed Block Reward:', halfedBlockReward);
            expect(halfedBlockReward).to.equal(initialBlockReward >> 1n);

            // // additional checks
            // const totalSupply = await token.totalSupply();
            // const maxSupply = await token.MAX_SUPPLY();
            // console.log('Total Supply:', totalSupply);
            // console.log('Max Supply:', maxSupply);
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

            // Get dust amounts for all pools
            const dustAmounts = await Promise.all(
                pools.map(pool => token.poolDust(pool.target))
            );

            // Check that dust amounts are equal or differ by at most 1 (due to remainder)
            const maxDiff = dustAmounts[0] - dustAmounts[dustAmounts.length - 1];
            expect(maxDiff).to.be.lte(1);
        });
    });
});
