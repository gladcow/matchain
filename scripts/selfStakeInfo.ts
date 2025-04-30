import { ethers } from "hardhat";

const CONTRACTS = {
    pool: "0xD0599258117ac78f20326A04aB90464078545b8d"
};

async function main() {

    const pool = await ethers.getContractAt("StakingPool", CONTRACTS.pool);

    const owner = await pool.owner();
    console.log(`Pool owner ${owner}`);

    const poolCreation = await pool.poolCreation();
    console.log(`Pool creation block ${poolCreation}`);

    const currentBlock = await ethers.provider.getBlockNumber();
    console.log(`Current block ${currentBlock}`);

    const blockSinceCreation = BigInt(currentBlock) - poolCreation;
    console.log(`Block since creation ${blockSinceCreation}`);

    const lockPeriod = await pool.initialLockPeriod();
    console.log(`Lock Period ${lockPeriod}`);

    const selfStake = await pool.currentStake(owner);
    console.log(`SelfStake ${ethers.formatEther(selfStake)}`);

    const unlocked = await pool.getAvailableSelfStake();
    console.log(`Unlocked ${ethers.formatEther(unlocked)}`);

    const locked = selfStake - unlocked;
    console.log(`Locked ${ethers.formatEther(locked)}`);
}

main()
    .then(() => process.exit(0))
    .catch(error => {
        console.error(error);
        process.exit(1);
    });