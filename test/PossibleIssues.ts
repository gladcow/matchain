import {
    loadFixture,
} from "@nomicfoundation/hardhat-toolbox/network-helpers";
import { expect } from "chai";
const { ethers, upgrades } = require("hardhat");
import { MATToken, StakingPoolFactory, PoolOwnership, StakingPool } from "../typechain-types";

describe("MATToken", function () {
    const lockPeriodDays = 730; // 2 years
    const vestingPeriodDays = 1095; // 3 years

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
            for (let i = 0; i < 1500; i++) {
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

    });
});