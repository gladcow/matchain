import {
    loadFixture,
} from "@nomicfoundation/hardhat-toolbox/network-helpers";
import { expect } from "chai";
import hre from "hardhat";
const {ethers, upgrades} = require("hardhat");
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

        const mintTx = await factory.connect(poolOwner).mintPool(poolOwner, "");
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
            
            // Try to unstake immediately - should fail due to vesting
            await expect(pool.connect(poolOwner).unstake(500_000))
                .to.be.revertedWith("selfstake is locked");

            await mine(1_000_001);
            
            // Now try to unstake after vesting period
            await expect(pool.connect(poolOwner).unstake(500_000))
                .to.emit(pool, "Unstaked")
                .withArgs(poolOwner.address, 500_000);
        
            // Verify selfStake was reduced
            expect(await pool.selfStake()).to.equal(500_000);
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
});