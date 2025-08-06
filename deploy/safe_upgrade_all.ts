import {MetaTransactionData, OperationType} from "@safe-global/safe-core-sdk-types";
import Safe from "@safe-global/protocol-kit";
import {network} from "hardhat";
import SafeApiKit from "@safe-global/api-kit";
import {FeeDistributionVault} from "../typechain-types";

const { ethers, upgrades } = require("hardhat");
const MATCHCONFIG_ADDRESS = process.env.MATCHCONFIG_ADDRESS;
const POOLFACTORY_ADDRESS = process.env.POOLFACTORY_ADDRESS;
const MATTOKEN_ADDRESS = process.env.MATTOKEN_ADDRESS;
const POOL_BEACON_ADDRESS = process.env.POOL_BEACON_ADDRESS;
const VAULT_ADDRESS = process.env.VAULT_ADDRESS;
const LSP_ADDRESS = process.env.LSP_ADDRESS;
const ADDITIONAL_BENEFICIARY_ADDRESS = process.env.ADDITIONAL_BENEFICIARY_ADDRESS ?? "0xcfd201D951b9ff9fA2A220abeAD3FDbf4E1e0B98";
const SAFE_ADDRESS = process.env.SAFE_ADDRESS;
const SAFE_TX_SERVICE_URL = process.env.SAFE_TX_SERVICE_URL; // For Matchain mainnet this is https://prod.matchain.keypersafe.xyz/api
const SAFE_PROPOSER_PRIVATE_KEY = process.env.SAFE_PROPOSER_PRIVATE_KEY;

const MATCHAIN_CHAINID = 698;

async function proxyUpgradeTransaction(proxyAddress: string, factoryName: string,
                                       proxyType:string) :Promise<MetaTransactionData> {
    const factory = await ethers.getContractFactory(factoryName);
    await upgrades.forceImport(proxyAddress,  factory);
    await upgrades.validateUpgrade(proxyAddress, factory);
    const implAddress = await upgrades.prepareUpgrade(proxyAddress, factory, {
        kind: proxyType // "transparent", "uups" or "beacon" depending on your proxy type
    });
    console.log(factoryName, "new implementation address is ", implAddress);

    const adminAddress = await upgrades.erc1967.getAdminAddress(proxyAddress);
    const upgradeIface = new ethers.Interface([
        "function upgradeAndCall(address proxy, address newImplementation, bytes memory data)",
    ]);
    const upgradeData = upgradeIface.encodeFunctionData("upgradeAndCall",
        [proxyAddress, implAddress, '0x']);
    const safeTransactionData: MetaTransactionData = {
        to: adminAddress,
        data: upgradeData,
        value: "0",
        operation: OperationType.Call
    };
    return safeTransactionData;
}

async function updateAll(): Promise<void> {
    if (!MATCHCONFIG_ADDRESS) { throw new Error("MATCHCONFIG_ADDRESS not set"); }
    if (!MATTOKEN_ADDRESS) { throw new Error("MATTOKEN_ADDRESS not set"); }
    if (!POOLFACTORY_ADDRESS) { throw new Error("POOLFACTORY_ADDRESS not set"); }
    if (!POOL_BEACON_ADDRESS) { throw new Error("POOL_BEACON_ADDRESS not set"); }
//    if (!VAULT_ADDRESS) { throw new Error("VAULT_ADDRESS not set"); }
//    if (!LSP_ADDRESS) { throw new Error("LSP_ADDRESS not set"); }
    if (!SAFE_ADDRESS) { throw new Error("SAFE_ADDRESS not set"); }
    if (!SAFE_PROPOSER_PRIVATE_KEY) { throw new Error("SAFE_PROPOSER_PRIVATE_KEY not set"); }

    console.log("MATCHCONFIG_ADDRESS", MATCHCONFIG_ADDRESS);
    console.log("POOLFACTORY_ADDRESS", POOLFACTORY_ADDRESS);
    console.log("MATTOKEN_ADDRESS", MATTOKEN_ADDRESS);
    console.log("POOL_BEACON_ADDRESS", POOL_BEACON_ADDRESS);
    // console.log("VAULT_ADDRESS", VAULT_ADDRESS);
    // console.log("LSP_ADDRESS", LSP_ADDRESS);

    const safeTransactionData = [
        await proxyUpgradeTransaction(MATCHCONFIG_ADDRESS, "MatchConfig", "transparent"),
        await proxyUpgradeTransaction(POOLFACTORY_ADDRESS, "StakingPoolFactory", "transparent"),
        await proxyUpgradeTransaction(MATTOKEN_ADDRESS, "MATToken", "transparent"),
        await proxyUpgradeTransaction(POOL_BEACON_ADDRESS, "StakingPool", "beacon"),
  //      await proxyUpgradeTransaction(VAULT_ADDRESS, "FeeDistributionVault", "transparent"),
  //      await proxyUpgradeTransaction(LSP_ADDRESS, "LiquidStakingPool", "transparent"),
    ];
 //   const FeeVaultFactory = await ethers.getContractFactory("FeeDistributionVault");
 //   const vault = await FeeVaultFactory.attach(VAULT_ADDRESS) as FeeDistributionVault;
 //   // check beneficiary and update if required
 //   const [addresses,  _] = await vault.getAllBeneficiaries();
 //   if (addresses.length == 1) {
 //       const setBenefeciariesData = vault.interface.encodeFunctionData("setBeneficiaries",
 //           [[addresses[0], ADDITIONAL_BENEFICIARY_ADDRESS], [80, 20]]);
 //       const transaction: MetaTransactionData = {
 //               to: vault.target.toString(),
 //               data: setBenefeciariesData,
 //               value: "0"
 //           };
 //       safeTransactionData.push(transaction);
 //   }

    const protocolKit = await Safe.init({
        provider: network.config.url,
        signer: SAFE_PROPOSER_PRIVATE_KEY!,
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

    const safeTx = await protocolKit.createTransaction({ transactions: safeTransactionData });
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
        safeTxHash,
        senderAddress: proposerAddress,
        senderSignature: proposerSignature.data
    });
    console.log("Transaction batch was proposed. Go to your Safe wallet and confirm them.");
}

updateAll()
    .then(() => process.exit(0))
    .catch(error => {
        console.error(error);
        process.exit(1);
    });
