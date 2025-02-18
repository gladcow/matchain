const { ethers, upgrades } = require("hardhat");

const POOL_BEACON_ADDRESS = process.env.POOL_BEACON_ADDRESS;

async function updatePoolBeacon() {
    console.log("POOL_BEACON_ADDRESS", POOL_BEACON_ADDRESS);
    const PoolFactory = await ethers.getContractFactory("StakingPool");
    const poolBeacon = await upgrades.upgradeBeacon(POOL_BEACON_ADDRESS, PoolFactory);
    console.log("Beacon upgraded");
}

updatePoolBeacon()
    .then(() => process.exit(0))
    .catch(error => {
        console.error(error);
        process.exit(1);
    });