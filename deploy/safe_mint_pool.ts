import {HardhatEthersSigner} from "@nomicfoundation/hardhat-ethers/signers";

const { ethers } = require("hardhat");
import { network } from 'hardhat';
import {MATToken, StakingPoolFactory, PoolOwnership, StakingPool} from "../typechain-types";
import Safe from '@safe-global/protocol-kit'
import SafeApiKit from '@safe-global/api-kit'
import { MetaTransactionData} from '@safe-global/safe-core-sdk-types'

const MATTOKEN_ADDRESS = process.env.MATTOKEN_ADDRESS;
const SAFE_ADDRESS = process.env.SAFE_ADDRESS;
const SAFE_TX_SERVICE_URL = process.env.SAFE_TX_SERVICE_URL; // For Matchain mainnet this is https://prod.matchain.keypersafe.xyz/api
const SAFE_PROPOSER_PRIVATE_KEY = process.env.SAFE_PROPOSER_PRIVATE_KEY;
const POOLOWNER_ADDRESS = process.env.POOLOWNER_ADDRESS;
const POOL_METADATA = process.env.POOL_METADATA;
const POOL_LOCK_DAYS = BigInt(3 * 365);
const POOL_VESTING_DAYS = BigInt(3 * 365);

const MATCHAIN_CHAINID = 698;

async function mintPool() {
    if (!MATTOKEN_ADDRESS) { throw new Error("MATTOKEN_ADDRESS not set"); }
    if (!SAFE_ADDRESS) { throw new Error("SAFE_ADDRESS not set"); }
    if (!SAFE_PROPOSER_PRIVATE_KEY) { throw new Error("SAFE_PROPOSER_PRIVATE_KEY not set"); }
    if (!POOLOWNER_ADDRESS) { throw new Error("POOLOWNER_ADDRESS not set"); }

    const MATTokenFactory = await ethers.getContractFactory("MATToken");
    const token = await MATTokenFactory.attach(MATTOKEN_ADDRESS) as MATToken;
    const PoolFactory = await ethers.getContractFactory("StakingPoolFactory");
    const factory = await PoolFactory.attach(await token.poolFactory()) as StakingPoolFactory;
    const approveData = token.interface.encodeFunctionData("approve",
        [factory.target, BigInt(1_000_000) * BigInt(10**18)]);
    const mintData = factory.interface.encodeFunctionData("mintPool",
        [POOLOWNER_ADDRESS!, POOL_METADATA!, POOL_LOCK_DAYS, POOL_VESTING_DAYS]);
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
            to: token.target.toString(),
            data: approveData,
            value: "0"
        },
        {
            to: factory.target.toString(),
            data: mintData,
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
    console.log("Transaction batch was proposed. Go to your Safe wallet and confirm them.");
}

mintPool()
    .then(() => process.exit(0))
    .catch(error => {
        console.error(error);
        process.exit(1);
    });