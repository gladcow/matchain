const { ethers } = require("hardhat");
import { MATToken, StakingPool } from "../typechain-types";
import { ContractTransactionReceipt } from "ethers";

const CONTRACTS = {
    token: "0xfcE3aF8402faa8E535a2Ae31C8696D5EB8FB28CC",
    pool: "0xD42EB945A98Bd5bf5d6B95EB019eCc412Cd4b2C1"
};

const STAKER_ADDRESS = "0xfe8FD71D3e33B480930090b97DaDabd3935D836E";

async function testRewardDistribution() {
    try {
        const token = await ethers.getContractAt("MATToken", CONTRACTS.token) as MATToken;
        const pool = await ethers.getContractAt("StakingPool", CONTRACTS.pool) as StakingPool;

        // Get initial states
        console.log("\nInitial State:");
        const lastRewardBlock = await token._lastRewardDistributionBlock();
        console.log("Last reward block:", lastRewardBlock.toString());

        // Get initial balances and stakes
        const poolOwner = await pool.owner();
        const initialOwnerBalance = await token.balanceOf(poolOwner);
        const initialPoolBalance = await token.balanceOf(CONTRACTS.pool);
        const initialStakerStake = await pool.currentStake(STAKER_ADDRESS);
        const initialTotalStake = await pool.totalStake();

        console.log("\nInitial Balances & Stakes:");
        console.log("Pool owner balance:", ethers.formatEther(initialOwnerBalance), "MAT");
        console.log("Pool balance:", ethers.formatEther(initialPoolBalance), "MAT");
        console.log("Staker stake:", ethers.formatEther(initialStakerStake), "MAT");
        console.log("Total staked:", ethers.formatEther(initialTotalStake), "MAT");
        console.log("Pool active:", await pool.active());

        // Calculate staker's percentage of total stake
        const stakerPercentage = (initialStakerStake * BigInt(100)) / initialTotalStake;
        console.log("Staker's percentage of total stake:", stakerPercentage.toString() + "%");

        // Call reward distribution
        console.log("\nCalling reward distribution...");
        const tx = await token.rewardDistribution();
        const receipt = await tx.wait() as ContractTransactionReceipt;

        if (!receipt) {
            throw new Error("Transaction failed to be mined");
        }

        const currentBlock = await ethers.provider.getBlockNumber();
        console.log("Current block:", currentBlock.toString());
        const blocksPassed = BigInt(currentBlock) - lastRewardBlock;
        console.log("Blocks passed:", blocksPassed.toString());
        // Calculate expected reward
        const rewardAmount = (blocksPassed * BigInt(10 ** 18)) / BigInt(3);
        console.log("Expected total reward:", ethers.formatEther(rewardAmount), "MAT");

        // Get final states
        const finalOwnerBalance = await token.balanceOf(poolOwner);
        const finalPoolBalance = await token.balanceOf(CONTRACTS.pool);
        const finalStakerStake = await pool.currentStake(STAKER_ADDRESS);
        const finalTotalStake = await pool.totalStake();

        // Calculate changes
        const ownerBalanceChange = finalOwnerBalance - initialOwnerBalance;
        const poolBalanceChange = finalPoolBalance - initialPoolBalance;
        const stakerStakeChange = finalStakerStake - initialStakerStake;

        console.log("\nReward Distribution Results:");
        console.log("-----------------------------");
        console.log("Owner rewards:", ethers.formatEther(ownerBalanceChange), "MAT");
        console.log("Pool balance change:", ethers.formatEther(poolBalanceChange), "MAT");
        console.log("Staker stake change:", ethers.formatEther(stakerStakeChange), "MAT");

        // Show reward events
        console.log("\nReward Events:");
        const rewardEvents = receipt.logs.filter(
            log => log.topics[0] === ethers.id("Reward(uint256)")
        );

        for (const event of rewardEvents) {
            const [amount] = ethers.AbiCoder.defaultAbiCoder().decode(
                ["uint256"],
                event.data
            );
            console.log(`Pool received ${ethers.formatEther(amount)} MAT as reward`);
        }

        // Final distribution summary
        console.log("\nFinal Distribution Summary:");
        console.log("---------------------------");
        console.log("New last reward block:", (await token._lastRewardDistributionBlock()).toString());
        console.log("Final owner balance:", ethers.formatEther(finalOwnerBalance), "MAT");
        console.log("Final pool balance:", ethers.formatEther(finalPoolBalance), "MAT");
        console.log("Final staker stake:", ethers.formatEther(finalStakerStake), "MAT");
        console.log("Final total stake:", ethers.formatEther(finalTotalStake), "MAT");

        // Calculate reward distribution percentage
        console.log("\nReward Distribution Analysis:");
        console.log("----------------------------");
        console.log("Owner share:", ethers.formatEther(ownerBalanceChange), "MAT");
        console.log("Pool share:", ethers.formatEther(poolBalanceChange), "MAT");
        console.log("Of which, staker received:", ethers.formatEther(stakerStakeChange), "MAT");

    } catch (error: unknown) {
        if (error instanceof Error) {
            if (error.message.includes("No blocks passed")) {
                console.log("\n⚠️ Error: No blocks have passed since last distribution");
                console.log("Please wait for some blocks to be mined and try again");
            } else {
                console.error("\nError during reward distribution:");
                console.error("Message:", error.message);
            }
        } else {
            console.error("\nUnknown error during reward distribution");
        }
        throw error;
    }
}

testRewardDistribution()
    .then(() => process.exit(0))
    .catch(() => process.exit(1));