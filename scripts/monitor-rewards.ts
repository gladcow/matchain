const { ethers } = require("hardhat");
import { MATToken, StakingPool, LiquidStakingPool } from "../typechain-types";
import { ContractTransactionReceipt } from "ethers";

const CONTRACTS = {
    matToken: "0x0b31C76D82CCC15FbB1667f20F213863A2a9cCeC",
    lsp: "0x2573d6e6B859875C29c84c4FeDAFa8ee586859C0",
    pool: "0xd70C82D41652f7E951Be44030AAa706308C69041",
};

async function testRewardDistribution() {
    try {
        const token = await ethers.getContractAt("MATToken", CONTRACTS.matToken) as MATToken;
        const pool = await ethers.getContractAt("StakingPool", CONTRACTS.pool) as StakingPool;
        const lsp = await ethers.getContractAt("LiquidStakingPool", CONTRACTS.lsp) as LiquidStakingPool;

        console.log("\nInitial State:");
        const lastRewardBlock = await token._lastRewardDistributionBlock();
        console.log("Last reward block:", lastRewardBlock.toString());

        const poolOwner = await pool.owner();
        const initialOwnerBalance = await token.balanceOf(poolOwner);
        const initialPoolBalance = await token.balanceOf(CONTRACTS.pool);
        const initialLSPStake = await pool.currentStake(CONTRACTS.lsp);
        const initialTotalStake = await pool.totalStake();
        const initialExchangeRate = await lsp.exchangeRate();

        console.log("\nInitial Balances & Stakes:");
        console.log("Pool owner balance:", ethers.formatEther(initialOwnerBalance), "MAT");
        console.log("Pool balance:", ethers.formatEther(initialPoolBalance), "MAT");
        console.log("LSP stake in pool:", ethers.formatEther(initialLSPStake), "MAT");
        console.log("Total staked:", ethers.formatEther(initialTotalStake), "MAT");
        console.log("LSP Exchange Rate:", ethers.formatEther(initialExchangeRate));
        console.log("Pool active:", await pool.active());

        const lspPercentage = (initialLSPStake * BigInt(100)) / initialTotalStake;
        console.log("LSP's percentage of total stake:", lspPercentage.toString() + "%");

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

        const rewardAmount = (blocksPassed * BigInt(10 ** 18)) / BigInt(3);
        console.log("Expected total reward:", ethers.formatEther(rewardAmount), "MAT");

        // final states
        const finalOwnerBalance = await token.balanceOf(poolOwner);
        const finalPoolBalance = await token.balanceOf(CONTRACTS.pool);
        const finalLSPStake = await pool.currentStake(CONTRACTS.lsp);
        const finalTotalStake = await pool.totalStake();
        const finalExchangeRate = await lsp.exchangeRate();

        const ownerBalanceChange = finalOwnerBalance - initialOwnerBalance;
        const poolBalanceChange = finalPoolBalance - initialPoolBalance;
        const lspStakeChange = finalLSPStake - initialLSPStake;
        const exchangeRateChange = finalExchangeRate - initialExchangeRate;

        console.log("\nReward Distribution Results:");
        console.log("-----------------------------");
        console.log("Owner rewards:", ethers.formatEther(ownerBalanceChange), "MAT");
        console.log("Pool balance change:", ethers.formatEther(poolBalanceChange), "MAT");
        console.log("LSP stake change:", ethers.formatEther(lspStakeChange), "MAT");
        console.log("Exchange rate change:", ethers.formatEther(exchangeRateChange));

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

        console.log("\nFinal Distribution Summary:");
        console.log("---------------------------");
        console.log("New last reward block:", (await token._lastRewardDistributionBlock()).toString());
        console.log("Final owner balance:", ethers.formatEther(finalOwnerBalance), "MAT");
        console.log("Final pool balance:", ethers.formatEther(finalPoolBalance), "MAT");
        console.log("Final LSP stake:", ethers.formatEther(finalLSPStake), "MAT");
        console.log("Final total stake:", ethers.formatEther(finalTotalStake), "MAT");
        console.log("Final exchange rate:", ethers.formatEther(finalExchangeRate));

        console.log("\nReward Distribution Analysis:");
        console.log("----------------------------");
        console.log("Owner share:", ethers.formatEther(ownerBalanceChange), "MAT");
        console.log("Pool share:", ethers.formatEther(poolBalanceChange), "MAT");
        console.log("LSP received:", ethers.formatEther(lspStakeChange), "MAT");
        console.log("stMAT value increased by:", ethers.formatEther(exchangeRateChange));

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