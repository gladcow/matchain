import {MetaTransactionData, OperationType} from "@safe-global/safe-core-sdk-types";
import Safe from "@safe-global/protocol-kit";
import {network} from "hardhat";
import SafeApiKit from "@safe-global/api-kit";

const { ethers, upgrades } = require("hardhat");
const POOLFACTORY_ADDRESS = process.env.POOLFACTORY_ADDRESS;
const SAFE_ADDRESS = process.env.SAFE_ADDRESS;
const SAFE_PROPOSER_PRIVATE_KEY = process.env.SAFE_PROPOSER_PRIVATE_KEY;

async function updatePoolFactory(): Promise<void> {
    if (!POOLFACTORY_ADDRESS) { throw new Error("POOLFACTORY_ADDRESS not set"); }
    if (!SAFE_ADDRESS) { throw new Error("SAFE_ADDRESS not set"); }
    if (!SAFE_PROPOSER_PRIVATE_KEY) { throw new Error("SAFE_PROPOSER_PRIVATE_KEY not set"); }

    console.log("POOLFACTORY_ADDRESS", POOLFACTORY_ADDRESS);
    const PoolFactory = await ethers.getContractFactory("StakingPoolFactory");
    await upgrades.validateUpgrade(POOLFACTORY_ADDRESS, PoolFactory);
    const implAddress = await upgrades.prepareUpgrade(POOLFACTORY_ADDRESS, PoolFactory, {
        kind: "transparent" // or "uups" depending on your proxy type
    });
    console.log("New implementation address is ", implAddress);

    const adminAddress = await upgrades.erc1967.getAdminAddress(POOLFACTORY_ADDRESS);
    const upgradeIface = new ethers.Interface([
        "function upgradeAndCall(address proxy, address newImplementation, bytes memory data)",
    ]);
    const upgradeData = upgradeIface.encodeFunctionData("upgradeAndCall",
        [POOLFACTORY_ADDRESS, implAddress, '0x']);
    const safeTransactionData: MetaTransactionData = {
        to: adminAddress,
        data: upgradeData,
        value: "0",
        operation: OperationType.Call
    };
    const protocolKit = await Safe.init({
        provider: network.config.url,
        signer: SAFE_PROPOSER_PRIVATE_KEY!,
        safeAddress: SAFE_ADDRESS!,
        isL1SafeSingleton: true
    });

    const safeTx = await protocolKit.createTransaction({ transactions: [safeTransactionData] });
    const safeTxHash = await protocolKit.getTransactionHash(safeTx);
    const proposerSignature = await protocolKit.signHash(safeTxHash);
    const proposerAddress = await ethers.computeAddress(SAFE_PROPOSER_PRIVATE_KEY!);
    const apiKit = new SafeApiKit({
        chainId: BigInt(network.config.chainId!)
        //txServiceUrl: "https://safe-transaction-chiado.safe.global"
    });
    await apiKit.proposeTransaction({
        safeAddress: SAFE_ADDRESS!,
        safeTransactionData: safeTx.data,
        safeTxHash,
        senderAddress: proposerAddress,
        senderSignature: proposerSignature.data
    });
    console.log("Transaction batch was proposed. Go to your Safe wallet and confirm them.");
}

updatePoolFactory()
    .then(() => process.exit(0))
    .catch(error => {
        console.error(error);
        process.exit(1);
    });