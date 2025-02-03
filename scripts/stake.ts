const { ethers } = require("hardhat");
import { MATToken, StakingPool } from "../typechain-types";

// Contract addresses from previous deployment
const CONTRACTS = {
    token: "0xfcE3aF8402faa8E535a2Ae31C8696D5EB8FB28CC",
    pool: "0xD42EB945A98Bd5bf5d6B95EB019eCc412Cd4b2C1"
};

const AMOUNTS = {
    transferAmount: ethers.parseEther("2000000"),  // 2M MAT
    stakeAmount: ethers.parseEther("1000000")      // 1M MAT
};

async function stakeAndTest() {
    try {
        // Get contract owner and staker signers
        const [owner] = await ethers.getSigners();
        if (!process.env.STAKER_PRIVATE_KEY) {
            throw new Error("STAKER_PRIVATE_KEY not found in environment variables");
        }
        const staker = new ethers.Wallet(process.env.STAKER_PRIVATE_KEY, ethers.provider);

        console.log("\nAccounts:");
        console.log("Owner:", owner.address);
        console.log("Staker:", staker.address);

        // Get contract instances
        const token = await ethers.getContractAt("MATToken", CONTRACTS.token) as MATToken;
        const pool = await ethers.getContractAt("StakingPool", CONTRACTS.pool) as StakingPool;

        // 1. Check initial balances
        console.log("\nInitial Balances:");
        console.log("Owner MAT Balance:", ethers.formatEther(await token.balanceOf(owner.address)));
        console.log("Staker MAT Balance:", ethers.formatEther(await token.balanceOf(staker.address)));

        // 2. Transfer MAT tokens to staker
        console.log("\nTransferring 2M MAT to staker...");
        const transferTx = await token.connect(owner).transfer(staker.address, AMOUNTS.transferAmount);
        await transferTx.wait();
        console.log("Transfer complete. Hash:", transferTx.hash);

        // 3. Verify pool registration
        console.log("\nVerifying pool registration...");
        const poolCount = await token.getPoolsCount();
        console.log("Total registered pools:", poolCount.toString());
        
        let poolFound = false;
        for (let i = 0; i < poolCount; i++) {
            const registeredPool = await token._pools(i);
            if (registeredPool.toLowerCase() === CONTRACTS.pool.toLowerCase()) {
                console.log(`✅ Pool found at index ${i}`);
                poolFound = true;
                break;
            }
        }
        if (!poolFound) {
            throw new Error("Pool not found in registered pools!");
        }

        // 4. Approve and stake tokens
        console.log("\nApproving tokens for staking...");
        const approveTx = await token.connect(staker).approve(CONTRACTS.pool, AMOUNTS.stakeAmount);
        await approveTx.wait();
        console.log("Tokens approved. Hash:", approveTx.hash);

        console.log("\nStaking 1M MAT tokens...");
        const stakeTx = await pool.connect(staker).stake(AMOUNTS.stakeAmount);
        const stakeReceipt = await stakeTx.wait();
        console.log("Stake complete. Hash:", stakeTx.hash);

        // 5. Verify stake
        console.log("\nVerifying stake...");
        const totalStaked = await pool.totalStake();
        console.log("Total staked in pool:", ethers.formatEther(totalStaked), "MAT");
        
        // Find Staked event
        const stakedEvent = stakeReceipt?.logs.find(
            log => log.topics[0] === ethers.id("Staked(address,uint256)")
        );
        if (stakedEvent) {
            const decodedEvent = ethers.AbiCoder.defaultAbiCoder().decode(
                ["uint256"],
                stakedEvent.data
            );
            console.log("Staked event amount:", ethers.formatEther(decodedEvent[0]), "MAT");
        }

        // // 6. Test reward distribution
        // console.log("\nTesting reward distribution...");
        // const beforeBlock = await token._lastRewardDistributionBlock();
        // console.log("Last reward block before:", beforeBlock.toString());

        // // Mine some blocks to ensure time passage
        // for(let i = 0; i < 10; i++) {
        //     await ethers.provider.send("evm_mine", []);
        // }

        // const rewardTx = await token.rewardDistribution();
        // await rewardTx.wait();
        // console.log("Reward distribution complete. Hash:", rewardTx.hash);

        // const afterBlock = await token._lastRewardDistributionBlock();
        // console.log("Last reward block after:", afterBlock.toString());

        // Final balances
        console.log("\nFinal Balances:");
        console.log("Owner MAT Balance:", ethers.formatEther(await token.balanceOf(owner.address)));
        console.log("Staker MAT Balance:", ethers.formatEther(await token.balanceOf(staker.address)));
        console.log("Pool Total Stake:", ethers.formatEther(await pool.totalStake()));
        console.log("Pool is active:", await pool.active());

    } catch (error) {
        console.error("\nExecution failed!");
        console.error("Error details:", error);
        throw error;
    }
}

stakeAndTest()
    .then(() => process.exit(0))
    .catch(() => process.exit(1));