import { ethers, upgrades, network } from "hardhat";

async function main() {
    const [deployer] = await ethers.getSigners();
    console.log(`\nNetwork: ${network.name}`);
    console.log("Deploying LSP contract with account:", deployer.address);

    const matTokenAddress = "0x971fE8DFeBc95D5DB96f32A9242D240D1a876Bb9";
    const stakingPoolAddress = "0xB576E2b8a94dad427B70Ba2dd7604C22429E06a7";
    const ownerAddress = "0xfe8FD71D3e33B480930090b97DaDabd3935D836E";

    // For now, set governance to be the same as the owner
    // This can be updated later via setGovernance
    const governanceAddress = ownerAddress;

    console.log("\nUsing addresses:");
    console.log("MAT Token:", matTokenAddress);
    console.log("Staking Pool:", stakingPoolAddress);
    console.log("Owner:", ownerAddress);

    // verifying contracts are accessible
    console.log("\nVerifying contract access...");
    const matVerified = await verifyMATToken(matTokenAddress);
    const poolVerified = await verifyStakingPool(stakingPoolAddress);

    if (!matVerified || !poolVerified) {
        console.error("\nMake sure to:");
        console.error("   1. Use a network with deployed MAT and Staking Pool contracts");
        console.error("   2. For local testing, use test files instead");
        console.error("   3. Verify the contract addresses are correct");
        process.exit(1);
    }
    console.log("Contracts verified successfully");

    // deploy LSP with proxy
    console.log("\nDeploying LSP...");
    const LiquidStakingPoolFactory = await ethers.getContractFactory("LiquidStakingPool");
    
    const liquidStakingPool = await upgrades.deployProxy(
        LiquidStakingPoolFactory,
        [
            matTokenAddress,
            stakingPoolAddress,
            ownerAddress,
            governanceAddress
        ],
        {
            initializer: 'initialize',
            initialOwner: ownerAddress
        }
    );

    await liquidStakingPool.waitForDeployment();

    const lspAddress = await liquidStakingPool.getAddress();
    console.log("LSP deployed to:", lspAddress);

    const implAddress = await upgrades.erc1967.getImplementationAddress(lspAddress);
    console.log("LSP Implementation:", implAddress);
}


async function verifyMATToken(address: string) {
    try {
        const code = await ethers.provider.getCode(address);
        if (code === "0x") {
            throw new Error(`No contract found at ${address}`);
        }
        const token = await ethers.getContractAt("MATToken", address);
        await token.getFunction("symbol").staticCall();
        return true;
    } catch (error) {
        console.error(`\nError accessing MATToken at ${address}:`);
        if (error instanceof Error) {
            console.error(`   ${error.message}`);
        } else {
            console.error(`   ${String(error)}`);
        }
        return false;
    }
}

async function verifyStakingPool(address: string) {
    try {
        const code = await ethers.provider.getCode(address);
        if (code === "0x") {
            throw new Error(`No contract found at ${address}`);
        }
        const pool = await ethers.getContractAt("StakingPool", address);
        await pool.getFunction("active").staticCall();
        return true;
    } catch (error) {
        console.error(`\nError accessing StakingPool at ${address}:`);
        if (error instanceof Error) {
            console.error(`   ${error.message}`);
        } else {
            console.error(`   ${String(error)}`);
        }
        return false;
    }
}

main()
    .then(() => process.exit(0))
    .catch((error) => {
        console.error("\nDeployment failed!");
        console.error("Error details:", error);
        process.exit(1);
    });