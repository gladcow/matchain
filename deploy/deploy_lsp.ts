import { ethers, upgrades, network } from "hardhat";

async function main() {
    const [deployer] = await ethers.getSigners();
    console.log(`\nNetwork: ${network.name}`);
    console.log("Deploying contracts with account:", deployer.address);

    const matTokenAddress = "0x638417a14E676DAD23c684E32b5A2880CF0BEE34";
    const stakingPoolAddress = "0xbd3EafB57A49b5581FB61ADEbF5481CdB68DC01c";
    const ownerAddress = deployer.address;
    const governanceAddress = deployer.address; // deployer as governance for simplicity

    console.log("\nUsing addresses:");
    console.log("MAT Token:", matTokenAddress);
    console.log("Staking Pool:", stakingPoolAddress);
    console.log("Owner/Governance:", ownerAddress);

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

    console.log("\nDeploying FeeDistributionVault...");
    const FeeDistributionVaultFactory = await ethers.getContractFactory("FeeDistributionVault");
    
    const feeVault = await upgrades.deployProxy(
        FeeDistributionVaultFactory,
        [ownerAddress],
        {
            initializer: 'initialize',
            initialOwner: ownerAddress
        }
    );
    
    await feeVault.waitForDeployment();
    const feeVaultAddress = await feeVault.getAddress();
    console.log("FeeDistributionVault deployed to:", feeVaultAddress);
    
    console.log("\nSetting beneficiary...");
    const setBeneficiaryTx = await feeVault.setBeneficiaries(
        [ownerAddress], // Just the deployer as beneficiary
        [100]           // 100% weight
    );
    await setBeneficiaryTx.wait();
    console.log("Beneficiary set to:", ownerAddress);

    console.log("\nDeploying LiquidStakingPool...");
    const LiquidStakingPoolFactory = await ethers.getContractFactory("LiquidStakingPool");
    
    const liquidStakingPool = await upgrades.deployProxy(
        LiquidStakingPoolFactory,
        [
            matTokenAddress,
            stakingPoolAddress,
            ownerAddress,
            governanceAddress,
            feeVaultAddress
        ],
        {
            initializer: 'initialize',
            initialOwner: ownerAddress
        }
    );
    
    await liquidStakingPool.waitForDeployment();
    
    const lspAddress = await liquidStakingPool.getAddress();
    console.log("LiquidStakingPool deployed to:", lspAddress);
    
    const lspImplAddress = await upgrades.erc1967.getImplementationAddress(lspAddress);
    const feeVaultImplAddress = await upgrades.erc1967.getImplementationAddress(feeVaultAddress);
    
    console.log("\nDeployment Summary:");
    console.log("--------------------");
    console.log("LiquidStakingPool Proxy:", lspAddress);
    console.log("LiquidStakingPool Implementation:", lspImplAddress);
    console.log("FeeDistributionVault Proxy:", feeVaultAddress);
    console.log("FeeDistributionVault Implementation:", feeVaultImplAddress);
    console.log("Owner/Governance/Beneficiary:", ownerAddress);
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