import {MATToken, StakingPoolFactory} from "../typechain-types";

const { ethers, upgrades } = require("hardhat");
const { getContractAddress } = require('@ethersproject/address')

async function deployAll() {
    // pre-calculate StakingPoolFactory address to initialize MATToken contract
    const [owner] = await ethers.getSigners();
    console.log("deployer", owner.address);
    const transactionCount = await owner.getNonce();
    let nonceIncrement = 2;
    if ((ethers.provider.network === "hardhat") || (ethers.provider.network === "localhost")) {
        nonceIncrement = 5; // hardhat creates proxies with several transactions
    }
    const poolFactoryAddress = getContractAddress({
        from: owner.address,
        nonce: transactionCount + nonceIncrement
    });
    console.log("StakingPoolFactory future address is:", poolFactoryAddress);
    // deploy MATToken contract
    const MATToken = await ethers.getContractFactory("MATToken");
    const token = await upgrades.deployProxy(MATToken, ["MATToken", "MAT", owner.address, BigInt(40_000_000) * BigInt(10**18), poolFactoryAddress]);
    await token.waitForDeployment();
    console.log("Token deployed to:", token.target);
    // Deploy StakingPool Beacon
    const StakingPool = await ethers.getContractFactory("StakingPool");
    const beacon = await upgrades.deployBeacon(StakingPool);
    await beacon.waitForDeployment();
    console.log("StakingPool Beacon deployed to:", beacon.target)
    // deploy StakingPoolFactory contract
    const StakingPoolFactory = await ethers.getContractFactory("StakingPoolFactory");
    const poolFactory = await upgrades.deployProxy(StakingPoolFactory, [token.target, beacon.target]) as StakingPoolFactory;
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