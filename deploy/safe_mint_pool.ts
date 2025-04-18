const { ethers, upgrades } = require("hardhat");
import {MATToken, StakingPoolFactory, PoolOwnership, StakingPool} from "../typechain-types";

const MATTOKEN_ADDRESS = process.env.MATTOKEN_ADDRESS;
const POOLOWNER_ADDRESS = process.env.POOLOWNER_ADDRESS;
const POOL_METADATA = process.env.POOL_METADATA;
const POOL_LOCK_DAYS = process.env.POOL_LOCK_DAYS ?? 3 * 365;
const POOL_VESTING_DAYS = process.env.POOL_VESTING_DAYS ?? 3 * 365;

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
    const tx = await factory.mintPool(
        POOLOWNER_ADDRESS!,
        POOL_METADATA!,
        POOL_LOCK_DAYS,
        POOL_VESTING_DAYS);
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