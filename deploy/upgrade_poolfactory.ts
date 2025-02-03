const { ethers, upgrades } = require("hardhat");
const POOLFACTORY_ADDRESS = process.env.POOLFACTORY_ADDRESS;

async function updatePoolFactory(): Promise<void> {
    console.log("POOLFACTORY_ADDRESS", POOLFACTORY_ADDRESS);
    const PoolFactory = await ethers.getContractFactory("StakingPoolFactory");
    const factory = await upgrades.upgradeProxy(POOLFACTORY_ADDRESS, PoolFactory);
    console.log("StakingPoolFactory upgraded");
}

updatePoolFactory()
    .then(() => process.exit(0))
    .catch(error => {
        console.error(error);
        process.exit(1);
    });