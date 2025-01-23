import {
    loadFixture,
} from "@nomicfoundation/hardhat-toolbox/network-helpers";
import { expect } from "chai";
import hre from "hardhat";
import {MATToken, StakingPoolFactory, PoolOwnership, PoolOwnership__factory} from "../typechain-types";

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
        await poolFactory.initialize(owner, token.getAddress());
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
            const mintTx = await poolFactory.connect(owner).mintPool(otherAccount);
            const mintReceipt = await mintTx.wait();
            console.log(mintReceipt);
        });

    });

});
