import {MATToken} from "../typechain-types";

const { ethers, upgrades } = require("hardhat");
const { getContractAddress } = require('@ethersproject/address')

async function deployAll() {
    // pre-calculate StakingPoolFactory address to initialize MATToken contract
    const [owner] = await ethers.getSigners()
    const transactionCount = await owner.getNonce()
    const poolFactoryAddress = getContractAddress({
        from: owner.address,
        nonce: transactionCount + 5 // because of the additional proxy contracts
    })
    console.log("StakingPoolFactory future address is:", poolFactoryAddress);
    // deploy MATToken contract
    const MATToken = await ethers.getContractFactory("MATToken");
    const token = await upgrades.deployProxy(MATToken, ["MATToken", "MAT", owner.address, BigInt(40_000_000) * BigInt(10**18), poolFactoryAddress]);
    await token.waitForDeployment();
    console.log("Token deployed to:", await token.getAddress());
    // Deploy StakingPool Beacon
    const StakingPool = await ethers.getContractFactory("StakingPool");
    const beacon = await upgrades.deployBeacon(StakingPool);
    await beacon.waitForDeployment();
    console.log("StakingPool Beacon deployed to:", await beacon.getAddress())
    // deploy StakingPoolFactory contract
    const StakingPoolFactory = await ethers.getContractFactory("StakingPoolFactory");
    const poolFactory = await upgrades.deployProxy(StakingPoolFactory, [await token.getAddress(), await beacon.getAddress()]);
    await poolFactory.waitForDeployment();
    console.log("StakingPoolFactory deployed to:", await poolFactory.getAddress());
}

deployAll()
    .then(() => process.exit(0))
    .catch(error => {
        console.error(error);
        process.exit(1);
    });