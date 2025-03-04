import { MATToken, StakingPoolFactory } from "../typechain-types";
const { ethers, upgrades } = require("hardhat");

// Configuration
const DEPLOY_CONFIG = {
    tokenName: "MATToken",
    tokenSymbol: "MAT",
};

// Pool minting configuration
const POOL_CONFIG = {
    lockPeriodDays: 730,    // 2 years
    vestingPeriodDays: 1095, // 3 years
    poolOwner: process.env.POOLOWNER_ADDRESS
};

// To store deployed addresses
let DEPLOYED = {
    token: "",
    factory: "",
    beacon: "",
    nft: ""
};

async function deploy() {
    const [deployer] = await ethers.getSigners();
    console.log("\nDeploying contracts with account:", deployer.address);

    // 1. Deploy StakingPoolFactory
    console.log("\nDeploying StakingPoolFactory...");
    const StakingPoolFactory = await ethers.getContractFactory("StakingPoolFactory");
    const factory = await StakingPoolFactory.deploy();
    await factory.waitForDeployment();
    DEPLOYED.factory = await factory.getAddress();
    console.log("StakingPoolFactory deployed to:", DEPLOYED.factory);

    // 2. Deploy MATToken
    console.log("\nDeploying MATToken...");
    const MATToken = await ethers.getContractFactory("MATToken");
    const token = await upgrades.deployProxy(
        MATToken,
        [
            DEPLOY_CONFIG.tokenName,
            DEPLOY_CONFIG.tokenSymbol,
            deployer.address,
            DEPLOYED.factory
        ]
    );
    await token.waitForDeployment();
    DEPLOYED.token = await token.getAddress();
    console.log("MATToken deployed to:", DEPLOYED.token);

    // 3. Deploy StakingPool Beacon
    console.log("\nDeploying StakingPool Beacon...");
    const StakingPool = await ethers.getContractFactory("StakingPool");
    const beacon = await upgrades.deployBeacon(StakingPool);
    await beacon.waitForDeployment();
    DEPLOYED.beacon = await beacon.getAddress();
    console.log("StakingPool Beacon deployed to:", DEPLOYED.beacon);

    // 4. Initialize Factory
    console.log("\nInitializing StakingPoolFactory...");
    const initTx = await factory.initialize(DEPLOYED.token, DEPLOYED.beacon);
    await initTx.wait();

    // 5. Get NFT address
    DEPLOYED.nft = await factory.ownershipNFT();

    console.log("\nDeployment Summary:");
    console.log("-------------------");
    console.log("MAT Token:", DEPLOYED.token);
    console.log("Factory:", DEPLOYED.factory);
    console.log("Beacon:", DEPLOYED.beacon);
    console.log("NFT Contract:", DEPLOYED.nft);

    return DEPLOYED;
}

async function mintPool() {
    if (!DEPLOYED.token || !DEPLOYED.factory) {
        throw new Error("Deploy contracts first!");
    }

    const [deployer] = await ethers.getSigners();
    const poolOwnerAddress = POOL_CONFIG.poolOwner ?? deployer.address;

    console.log("\nMinting Pool:");
    console.log("-------------");
    console.log("Using Token:", DEPLOYED.token);
    console.log("Using Factory:", DEPLOYED.factory);
    console.log("Pool Owner:", poolOwnerAddress);

    // Get contracts
    const token = await ethers.getContractAt("MATToken", DEPLOYED.token);
    const factory = await ethers.getContractAt("StakingPoolFactory", DEPLOYED.factory);

    // Check balance
    const balance = await token.balanceOf(deployer.address);
    console.log("\nMAT Balance:", ethers.formatEther(balance), "MAT");

    // Approve tokens
    console.log("\nApproving tokens to factory...");
    const txApprove = await token.approve(DEPLOYED.factory, ethers.parseEther("1000000"));
    await txApprove.wait();
    console.log("✅ Tokens approved");

    // Create pool
    console.log("\nCreating pool...");
    const tx = await factory.mintPool(
        poolOwnerAddress,
        "ipfs://bafkreih4kfuqzwo4cxvbnv3mowc4a6vdwbfegbt5cxhtlfdirtdqli5fuy",
        POOL_CONFIG.lockPeriodDays,
        POOL_CONFIG.vestingPeriodDays
    );

    console.log("Waiting for transaction confirmation...");
    const receipt = await tx.wait();

    // Find the PoolMinted event
    const poolMintedEvent = receipt.logs.find(
        (log: { topics: any[]; }) => log.topics[0] === ethers.id("PoolMinted(address)")
    );

    if (!poolMintedEvent) {
        throw new Error("Pool creation event not found in logs!");
    }

    // Extract pool address from PoolMinted event
    const poolAddress = ethers.getAddress("0x" + poolMintedEvent.data.slice(26));

    // Find the NFT Transfer event
    const transferEvent = receipt.logs.find(
        (log: { topics: any[]; address: string; }) =>
            log.topics[0] === ethers.id("Transfer(address,address,uint256)") &&
            log.address.toLowerCase() === DEPLOYED.nft.toLowerCase()
    );

    if (!transferEvent) {
        throw new Error("NFT transfer event not found!");
    }

    const nftTokenId = ethers.toBigInt(transferEvent.topics[3]);

    // Verify pool contract
    const pool = await ethers.getContractAt("StakingPool", poolAddress);
    const initialSelfStakeAmount = await pool.initialSelfStakeAmount();
    const isActive = await pool.active();

    console.log("\nPool Creation Summary:");
    console.log("--------------------");
    console.log("Pool Address:", poolAddress);
    console.log("NFT Contract:", DEPLOYED.nft);
    console.log("NFT Token ID:", nftTokenId.toString());
    console.log("Pool Owner:", poolOwnerAddress);
    console.log("Initial Self Stake:", ethers.formatEther(initialSelfStakeAmount), "MAT");
    console.log("Pool Active:", isActive);

    console.log("\nTo import NFT to MetaMask:");
    console.log("1. Go to NFTs tab");
    console.log("2. Click Import NFTs");
    console.log("3. Contract address:", DEPLOYED.nft);
    console.log("4. Token ID:", nftTokenId.toString());

    return { poolAddress, nftTokenId };
}

async function main() {
    // Deploy contracts
    await deploy();

    // Comment out the following section to skip pool minting
    console.log("\n=== Starting Pool Minting ===");
    await mintPool();
}

main()
    .then(() => process.exit(0))
    .catch((error) => {
        console.error("\nExecution failed!");
        console.error("Error details:", error);
        process.exit(1);
    });