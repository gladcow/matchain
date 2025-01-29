import {MATToken, StakingPoolFactory} from "../typechain-types";

const { ethers, upgrades } = require("hardhat");
const { getContractAddress } = require('@ethersproject/address')

const INITIAL_OWNER_ADDRESS = process.env.INITIAL_OWNER_ADDRESS;

async function deployAll() {
    // pre-calculate StakingPoolFactory address to initialize MATToken contract
    const [deployer] = await ethers.getSigners();
    const initialOwner = INITIAL_OWNER_ADDRESS ?? deployer;
    console.log("deployer", deployer.address);
    console.log("owner", initialOwner);
    const transactionCount = await deployer.getNonce();
    let nonceIncrement = 2;
    if ((ethers.provider.network === "hardhat") || (ethers.provider.network === "localhost")) {
        nonceIncrement = 5; // hardhat creates proxies with several transactions
    }
    const poolFactoryAddress = getContractAddress({
        from: deployer.address,
        nonce: transactionCount + nonceIncrement
    });
    console.log("StakingPoolFactory future address is:", poolFactoryAddress);
    // deploy MATToken contract
    const MATToken = await ethers.getContractFactory("MATToken");
    const token = await upgrades.deployProxy(
        MATToken,
        ["MATToken", "MAT", initialOwner, BigInt(40_000_000) * BigInt(10**18), poolFactoryAddress],
        {initialOwner: initialOwner}
    );
    await token.waitForDeployment();
    console.log("Token deployed to:", token.target);
    // Deploy StakingPool Beacon
    const StakingPool = await ethers.getContractFactory("StakingPool");
    const beacon = await upgrades.deployBeacon(StakingPool, {initialOwner: initialOwner});
    await beacon.waitForDeployment();
    console.log("StakingPool Beacon deployed to:", beacon.target)
    // deploy StakingPoolFactory contract
    const StakingPoolFactory = await ethers.getContractFactory("StakingPoolFactory");
    const poolFactory = await upgrades.deployProxy(
        StakingPoolFactory,
        [token.target, beacon.target],
        {initialOwner: initialOwner}
    ) as StakingPoolFactory;
    await poolFactory.waitForDeployment();
    console.log("StakingPoolFactory deployed to:", poolFactory.target);
    console.log("Ownership NFT contract:", await poolFactory.ownershipNFT());
}

deployAll()
    .then(() => process.exit(0))
    .catch(error => {
        console.error(error);
        process.exit(1);
    });