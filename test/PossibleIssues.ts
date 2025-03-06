import {
    loadFixture,
} from "@nomicfoundation/hardhat-toolbox/network-helpers";
import { expect } from "chai";
const { ethers, upgrades } = require("hardhat");
import {MATToken, StakingPoolFactory, PoolOwnership, StakingPool, MatchConfig} from "../typechain-types";
import {mine} from "@nomicfoundation/hardhat-network-helpers";

describe("MATToken", function () {
    const lockPeriodDays = 730; // 2 years
    const vestingPeriodDays = 1095; // 3 years

    // We define a fixture to reuse the same setup in every test.
    // We use loadFixture to run this setup once, snapshot that state,
    // and reset Hardhat Network to that snapshot in every test.
    async function deployFixture() {

        // Contracts are deployed using the first signer/account by default
        const [owner, otherAccount, poolOwner1, poolOwner2, delegator, ...otherAccounts] = await ethers.getSigners();

        // config creation
        const MatchConfigFactory = await ethers.getContractFactory("MatchConfig");
        const config = (await MatchConfigFactory.deploy()) as MatchConfig;
        await config.waitForDeployment();

        // token creation
        const MATTokenFactory = await ethers.getContractFactory("MATToken");
        const token = (await MATTokenFactory.deploy()) as MATToken;
        await token.waitForDeployment();

        // Pool beacon creation
        const StakingPool = await ethers.getContractFactory("StakingPool");
        const beacon = await upgrades.deployBeacon(StakingPool);
        await beacon.waitForDeployment();

        // pool factory creation
        const StakingPoolFactoryFactory =
            await ethers.getContractFactory("StakingPoolFactory");
        const poolFactory = (await StakingPoolFactoryFactory.deploy()) as StakingPoolFactory;
        await poolFactory.waitForDeployment();
        // contracts initialization
        await config.initialize(owner.address);
        await config.setToken(token.target);
        await config.setPoolFactory(poolFactory.target);
        await token.initialize("Matchain", "MAT", owner, config.target);
        await poolFactory.initialize(config.target, beacon.target);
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

    describe("Possible issues", function () {
        it("Stack overflow during reward distribution", async function () {
            const { token, poolFactory, poolOwnership, owner, otherAccount } = await loadFixture(deployFixture);
            const mintTx = await poolFactory.connect(owner).mintPool(otherAccount.address, "", lockPeriodDays, vestingPeriodDays);
            const mintReceipt = await mintTx.wait();
            expect(mintReceipt?.logs.length).to.equal(5);
            const poolAddressRaw = mintReceipt?.logs[4].data;
            const poolAddress = ethers.getAddress(`0x${poolAddressRaw!.slice(-40)}`);
            const StakingPoolFactory =
                await ethers.getContractFactory("StakingPool");
            const pool = await StakingPoolFactory.attach(poolAddress) as StakingPool;
            expect(await pool.owner()).to.equal(otherAccount.address);
            for (let i = 0; i < 150; i++) {
                const wallet = ethers.Wallet.createRandom(ethers.provider);
                const address = wallet.address;
                await owner.sendTransaction({
                    to: address,
                    value: 1000000000000000,
                });
                await token.connect(owner).transfer(address, BigInt(1) * BigInt(10**18));
                await token.connect(wallet).approve(pool.target, BigInt(1) * BigInt(10**18));
                await pool.connect(wallet).stake(BigInt(1) * BigInt(10**18));
            }
            const tx3 = await token.rewardDistribution();
            const txReceipt = await tx3.wait();
            // console.log("txReceipt", txReceipt);
        });

        it("Should distribute rewards across maximum pools", async function () {
            const { token, poolFactory, owner, otherAccounts } = await
                loadFixture(deployFixture);
            const maxPools = await token.MAX_POOL_NUMBER();
            console.log("\nInitial State:");
            console.log("Total Supply:", await token.totalSupply());
            console.log("Total Emitted:", await token.totalEmitted());
            // Create maximum number of pools (21)
            for (let i = 0; i < maxPools; i++) {
                // Transfer tokens for self-stake
                const mintAmount = ethers.parseEther("1000000"); // 1M tokens
                await token.approve(poolFactory.target, mintAmount);
                // Create pool
                await poolFactory.mintPool(
                    owner.address,
                    "",
                    lockPeriodDays,
                    vestingPeriodDays
                );
                console.log(`Pool ${i + 1} created with 1M tokens self-stake`);
            }
            // Mine blocks to generate rewards
            await mine(2);
            console.log("\nBefore Reward Distribution:");
            console.log("Total Supply:", await token.totalSupply());
            console.log("Total Emitted:", await token.totalEmitted());
            // Trigger reward distribution
            await token.rewardDistribution();
            console.log("\nAfter Reward Distribution:");
            console.log("Total Supply:", await token.totalSupply());
            console.log("Total Emitted:", await token.totalEmitted());
            // Verify total supply matches total emitted
            expect(await token.totalSupply()).to.equal(await token.totalEmitted());
            await mine(700);
            // Trigger reward distribution
            await token.rewardDistribution();
            console.log("\nAfter Second Reward Distribution:");
            console.log("Total Supply:", await token.totalSupply());
            console.log("Total Emitted:", await token.totalEmitted());
            // Verify total supply matches total emitted
            expect(await token.totalSupply()).to.equal(await token.totalEmitted());
        });

    });
});