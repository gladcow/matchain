const { ethers, upgrades } = require("hardhat");
import {MATToken, StakingPoolFactory, PoolOwnership, StakingPool} from "../typechain-types";

const MATTOKEN_ADDRESS = process.env.MATTOKEN_ADDRESS;
const POOLOWNER_ADDRESS = process.env.POOLOWNER_ADDRESS ?? "0x25fE23A2ba03587630b26Ab8413C787FfBB832F1";
const POOL_METADATA = process.env.POOL_METADATA ?? "ipfs://bafkreih4kfuqzwo4cxvbnv3mowc4a6vdwbfegbt5cxhtlfdirtdqli5fuy";

async function mintPool() {
    console.log("MATTOKEN_ADDRESS", MATTOKEN_ADDRESS);
    console.log("POOLOWNER_ADDRESS", POOLOWNER_ADDRESS);
    console.log("POOL_METADATA", POOL_METADATA);
    const MATTokenFactory = await ethers.getContractFactory("MATToken");
    const token = await MATTokenFactory.attach(MATTOKEN_ADDRESS) as MATToken;
    const PoolFactory = await ethers.getContractFactory("StakingPoolFactory");
    const factoryAddress = await token.poolFactory();
    console.log("FactoryAddress:", factoryAddress);
    const factory = await PoolFactory.attach(await token.poolFactory()) as StakingPoolFactory;
    console.log("Ownership NFT contract:", await factory.ownershipNFT());
    const txApprove = await token.approve(factory.target, BigInt(1_000_000) * BigInt(10**18));
    await txApprove.wait();
    const tx = await factory.mintPool(POOLOWNER_ADDRESS, POOL_METADATA, 365 * 3, 365 * 3);
    const txReceipt = await tx.wait();
    const poolAddress = ethers.getAddress(
        "0x" + BigInt(txReceipt?.logs[5].data!).toString(16).padStart(40, '0')
    );
    console.log("PoolAddress:", poolAddress);
}

mintPool()
    .then(() => process.exit(0))
    .catch(error => {
        console.error(error);
        process.exit(1);
    });