import {
    loadFixture,
} from "@nomicfoundation/hardhat-toolbox/network-helpers";
import { expect } from "chai";
import hre from "hardhat";
import {MATToken, StakingPoolFactory, PoolOwnership, StakingPool} from "../typechain-types";

describe("MATToken", function () {
    // We define a fixture to reuse the same setup in every test.
    // We use loadFixture to run this setup once, snapshot that state,
    // and reset Hardhat Network to that snapshot in every test.
    async function deployFixture() {

        // Contracts are deployed using the first signer/account by default
        const [owner, otherAccount] = await hre.ethers.getSigners();

        const MATTokenFactory = await hre.ethers.getContractFactory("MATToken");
        const token = (await MATTokenFactory.deploy()) as MATToken;
        await token.waitForDeployment();
        const StakingPoolFactoryFactory =
            await hre.ethers.getContractFactory("StakingPoolFactory");
        const poolFactory = (await StakingPoolFactoryFactory.deploy()) as StakingPoolFactory;
        await poolFactory.waitForDeployment();
        await token.initialize("MATToken", "MAT", owner, 40_000_000, poolFactory);
        await poolFactory.initialize(token.getAddress());
        const PoolOwnershipFactory =
            await hre.ethers.getContractFactory("PoolOwnership");
        const poolOwnership =
            PoolOwnershipFactory.attach(await poolFactory.ownershipNFT()) as PoolOwnership;

        return { token, poolFactory, poolOwnership, owner, otherAccount };
    }

    describe("Deployment", function () {
        it("Should set the right owner", async function () {
            const { token, owner } = await loadFixture(deployFixture);

            expect(await token.owner()).to.equal(owner.address);
        });

    });

    describe("Possible issues", function () {
        it("Stack overflow during reward distribution", async function () {
            const { token, poolFactory, poolOwnership, owner, otherAccount } = await loadFixture(deployFixture);
            const mintTx = await poolFactory.connect(owner).mintPool(otherAccount, "");
            const mintReceipt = await mintTx.wait();
            expect(mintReceipt?.logs.length).to.equal(4);
            const poolAddress = hre.ethers.getAddress("0x" + BigInt(mintReceipt?.logs[3].data!).toString(16));
            const StakingPoolFactory =
                await hre.ethers.getContractFactory("StakingPool");
            const pool = await StakingPoolFactory.attach(poolAddress) as StakingPool;
            expect(await pool.owner()).to.equal(otherAccount.address);
            for (let i = 0; i < 2000; i++) {
                const wallet = hre.ethers.Wallet.createRandom(hre.ethers.provider);
                const address = wallet.address;
                await owner.sendTransaction({
                    to: address,
                    value: 1000000000000000,
                });
                await token.connect(owner).transfer(address,  1);
                await token.connect(wallet).approve(pool.target, 1);
                await pool.connect(wallet).stake(1);
            }
            const tx3 = await token.rewardDistribution();
            const txReceipt = await tx3.wait();
            console.log("txReceipt", txReceipt);
        });

    });

});
