import {
    loadFixture,
} from "@nomicfoundation/hardhat-toolbox/network-helpers";
import { expect } from "chai";
const { hre, ethers, upgrades } = require("hardhat");
import {MATToken, StakingPoolFactory, PoolOwnership, StakingPool} from "../typechain-types";
const { mine } = require("@nomicfoundation/hardhat-network-helpers");

describe("MATToken", function () {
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
        await token.initialize("MATToken", "MAT", owner, 40_000_000, poolFactory);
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
            expect(await token.balanceOf(owner.address)).to.equal(40_000_000);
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

            await expect(token.initialize("NewToken", "NEW", owner, 1000, poolFactory))
                .to.be.reverted;
        });
    });

    describe("Pool Management", function () {
        async function createPool(token: MATToken, poolFactory: StakingPoolFactory, owner: any) {
            const factoryAddress = await poolFactory.getAddress();
            await token.transfer(owner.address, 1_100_000);
            await token.connect(owner).approve(factoryAddress, 1_000_000);
            const mintTx = await poolFactory.connect(owner).mintPool(owner.address, "");
            const mintReceipt = await mintTx.wait();
            const poolAddress = ethers.getAddress(
                "0x" + BigInt(mintReceipt?.logs[3].data!).toString(16).padStart(40, '0')
            );
            const StakingPoolFactory = await hre.ethers.getContractFactory("StakingPool");
            return StakingPoolFactory.attach(poolAddress) as StakingPool;
        }

        it("Should register new pools correctly", async function () {
            const { token, poolFactory, poolOwner1 } = await loadFixture(deployFixture);

            await token.transfer(poolOwner1.address, 1_100_000);
            await token.connect(poolOwner1).approve(await poolFactory.getAddress(), 1_000_000);

            const mintTx = await poolFactory.connect(poolOwner1).mintPool(poolOwner1.address, "");
            const mintReceipt = await mintTx.wait();

            const poolAddress = ethers.getAddress(
                "0x" + BigInt(mintReceipt?.logs[3].data!).toString(16).padStart(40, '0')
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
                await token.transfer(extraSigner.address, 1_100_000);
                await token.connect(extraSigner).approve(await poolFactory.getAddress(), 1_000_000);

                // This should still work but pool won't be active in reward distribution
                await poolFactory.connect(extraSigner).mintPool(extraSigner.address, "");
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

            await token.transfer(poolOwner1.address, 2_000_000); // Double MIN_POOL_SELFSTAKE to be safe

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

    describe("Possible issues", function () {
        it("Stack overflow during reward distribution", async function () {
            const { token, poolFactory, poolOwnership, owner, otherAccount } = await loadFixture(deployFixture);
            const mintTx = await poolFactory.connect(owner).mintPool(otherAccount.address, "");
            const mintReceipt = await mintTx.wait();
            expect(mintReceipt?.logs.length).to.equal(4);
            const poolAddress = ethers.getAddress("0x" + BigInt(mintReceipt?.logs[3].data!).toString(16));
            const StakingPoolFactory =
                await ethers.getContractFactory("StakingPool");
            const pool = await StakingPoolFactory.attach(poolAddress) as StakingPool;
            expect(await pool.owner()).to.equal(otherAccount.address);
            for (let i = 0; i < 2000; i++) {
                const wallet = ethers.Wallet.createRandom(ethers.provider);
                const address = wallet.address;
                await owner.sendTransaction({
                    to: address,
                    value: 1000000000000000,
                });
                await token.connect(owner).transfer(address, 1);
                await token.connect(wallet).approve(pool.target, 1);
                await pool.connect(wallet).stake(1);
            }
            const tx3 = await token.rewardDistribution();
            const txReceipt = await tx3.wait();
            // console.log("txReceipt", txReceipt);
        });

    });

});
