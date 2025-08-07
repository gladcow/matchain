import { ethers, upgrades, network } from "hardhat";
import Safe from "@safe-global/protocol-kit";
import {MetaTransactionData} from "@safe-global/safe-core-sdk-types";
import SafeApiKit from "@safe-global/api-kit";

const MATTOKEN_ADDRESS = process.env.MATTOKEN_ADDRESS;
const INITIAL_OWNER_ADDRESS = process.env.INITIAL_OWNER_ADDRESS;
const STAKING_POOL_FOR_LSP = process.env.STAKING_POOL_FOR_LSP;
const ADDITIONAL_BENEFICIARY_ADDRESS = process.env.ADDITIONAL_BENEFICIARY_ADDRESS ? process.env.ADDITIONAL_BENEFICIARY_ADDRESS : "0xcfd201D951b9ff9fA2A220abeAD3FDbf4E1e0B98";
const SAFE_ADDRESS = process.env.SAFE_ADDRESS;
const SAFE_TX_SERVICE_URL = process.env.SAFE_TX_SERVICE_URL; // For Matchain mainnet this is https://prod.matchain.keypersafe.xyz/api
const SAFE_PROPOSER_PRIVATE_KEY = process.env.SAFE_PROPOSER_PRIVATE_KEY;

const MATCHAIN_CHAINID = 698;

async function main() {
    const [deployer] = await ethers.getSigners();
    console.log(`\nNetwork: ${network.name}`);
    console.log("Deploying contracts with account:", deployer.address);

    if(!MATTOKEN_ADDRESS) {
        throw new Error("MATTOKEN_ADDRESS is undefined");
    }
    if(!INITIAL_OWNER_ADDRESS) {
        throw new Error("INITIAL_OWNER_ADDRESS is undefined");
    }
    if(!STAKING_POOL_FOR_LSP) {
        throw new Error("STAKING_POOL_FOR_LSP is undefined");
    }
    if (!SAFE_ADDRESS) {
        throw new Error("SAFE_ADDRESS not set");
    }
    if (!SAFE_PROPOSER_PRIVATE_KEY) {
        throw new Error("SAFE_PROPOSER_PRIVATE_KEY not set");
    }
    if(!ADDITIONAL_BENEFICIARY_ADDRESS) {
        console.log("ADDITIONAL_BENEFICIARY_ADDRESS is undefined, use only 1 beneficiary");
    }

    const ownerAddress = INITIAL_OWNER_ADDRESS;

    console.log("\nUsing addresses:");
    console.log("MAT Token:", MATTOKEN_ADDRESS);
    console.log("Staking Pool:", STAKING_POOL_FOR_LSP);
    console.log("Owner:", ownerAddress);
    console.log("Additional benefeciary:", ADDITIONAL_BENEFICIARY_ADDRESS);

    console.log("\nVerifying contract access...");
    const matVerified = await verifyMATToken(MATTOKEN_ADDRESS);
    const poolVerified = await verifyStakingPool(STAKING_POOL_FOR_LSP);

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
        [ownerAddress, MATTOKEN_ADDRESS],
        {
            initializer: 'initialize',
            initialOwner: ownerAddress
        }
    );
    
    await feeVault.waitForDeployment();
    const feeVaultAddress = await feeVault.getAddress();
    console.log("FeeDistributionVault deployed to:", feeVaultAddress);
    
    console.log("\nSetting beneficiary...");
    const setBenefeciariesData = feeVault.interface.encodeFunctionData("setBeneficiaries",
        [[ownerAddress, ADDITIONAL_BENEFICIARY_ADDRESS], [80, 20]]);

    const protocolKit = await Safe.init({
        provider: network.config.url,
        signer: process.env.SAFE_PROPOSER_PRIVATE_KEY!,
        safeAddress: SAFE_ADDRESS!,
        contractNetworks: {
            [MATCHAIN_CHAINID]: { // use this addresses for Matchain only,  other chains use default values
                safeProxyFactoryAddress: '0xa6B71E26C5e0845f74c812102Ca7114b6a896AB2',
                multiSendAddress: '0xA238CBeb142c10Ef7Ad8442C6D1f9E89e07e7761',
                multiSendCallOnlyAddress: '0x40A2aCCbd92BCA938b02010E17A5b8929b49130D',
                signMessageLibAddress: '0xA65387F16B013cf2Af4605Ad8aA5ec25a2cbA3a2',
                createCallAddress: '0x7cbB62EaA69F79e6873cD1ecB2392971036cFAa4',
            }
        }
    });
    const transactions: MetaTransactionData[] = [
        {
            to: feeVault.target.toString(),
            data: setBenefeciariesData,
            value: "0"
        }
    ]
    const safeTx = await protocolKit.createTransaction({ transactions });
    const safeTxHash = await protocolKit.getTransactionHash(safeTx);
    const proposerSignature = await protocolKit.signHash(safeTxHash);
    const proposerAddress = await ethers.computeAddress(SAFE_PROPOSER_PRIVATE_KEY!);
    const apiKit = new SafeApiKit({
        chainId: BigInt(network.config.chainId!),
        txServiceUrl: SAFE_TX_SERVICE_URL
    });
    await apiKit.proposeTransaction({
        safeAddress: SAFE_ADDRESS!,
        safeTransactionData: safeTx.data,
        safeTxHash: safeTxHash,
        senderAddress: proposerAddress,
        senderSignature: proposerSignature.data
    });
    console.log("Transaction batch for setting beneficiary was proposed. Go to your Safe wallet and confirm them.");

    console.log("\nDeploying LiquidStakingPool...");
    const LiquidStakingPoolFactory = await ethers.getContractFactory("LiquidStakingPool");
    
    const liquidStakingPool = await upgrades.deployProxy(
        LiquidStakingPoolFactory,
        [
            MATTOKEN_ADDRESS,
            STAKING_POOL_FOR_LSP,
            ownerAddress,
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
    console.log("Owner/Beneficiary:", ownerAddress);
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