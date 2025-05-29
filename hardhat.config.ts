import { HardhatUserConfig } from "hardhat/config";
import "@nomicfoundation/hardhat-toolbox";
import "@openzeppelin/hardhat-upgrades";
import * as dotenv from "dotenv";
require('hardhat-abi-exporter');

dotenv.config();

// If not set, it uses ours Alchemy's default API key.
// You can get your own at https://dashboard.alchemyapi.io
const providerApiKey = process.env.ALCHEMY_API_KEY || "oKxs-03sij-U_N0iOlrSsZFr29-IqbuF";

const holeskyApiKey = process.env.API_KEY || "https://ethereum-holesky-rpc.publicnode.com";

if (!process.env.DEPLOYER_PRIVATE_KEY) {
    throw new Error("Please set your PRIVATE_KEY in a .env file");
}

const deployerPrivateKey = process.env.DEPLOYER_PRIVATE_KEY;


const config: HardhatUserConfig = {
    solidity: "0.8.28",
    defaultNetwork: "hardhat",
    networks: {
        hardhat: {
            forking: {
                url: `https://eth-mainnet.alchemyapi.io/v2/${providerApiKey}`,
                enabled: process.env.MAINNET_FORKING_ENABLED === "true",
            },
        },
        testnet: {
            url: `https://testnet-rpc.matchain.io`,
            accounts: [deployerPrivateKey],
        },
        matchain: {
            url: `https://rpc.matchain.io`,
            accounts: [deployerPrivateKey],
            chainId: 698,
        },
        holesky: {
            url: holeskyApiKey,
            accounts: [process.env.DEPLOYER_PRIVATE_KEY],
            chainId: 17000
        },
        bnbtestnet: {
            url: "https://data-seed-prebsc-1-s1.binance.org:8545",
            chainId: 97,
            gasPrice: 20000000000,
            accounts: [process.env.DEPLOYER_PRIVATE_KEY],
        },
        gnosis: {
            url: "https://rpc.gnosischain.com",
            accounts: [process.env.DEPLOYER_PRIVATE_KEY],
            chainId: 100,
        },
    },
    abiExporter: {
        path: './data/abi',
        runOnCompile: true,
        clear: true,
        spacing: 2,
        format: "json",
    },
    etherscan: {
        apiKey: {
            // Is not required by blockscout. Can be any non-empty string
            'matchain': "abc"
        },
        customChains: [
            {
                network: "matchain",
                chainId: 698,
                urls: {
                    apiURL: "https://matchscan.io/api",
                    browserURL: "https://matchscan.io/",
                }
            }
        ]
    },
};

export default config;