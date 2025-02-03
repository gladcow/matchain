import { HardhatUserConfig } from "hardhat/config";
import "@nomicfoundation/hardhat-toolbox";
import "@openzeppelin/hardhat-upgrades";
import * as dotenv from "dotenv";

dotenv.config();

// If not set, it uses ours Alchemy's default API key.
// You can get your own at https://dashboard.alchemyapi.io
const providerApiKey = process.env.ALCHEMY_API_KEY || "oKxs-03sij-U_N0iOlrSsZFr29-IqbuF";
// If not set, it uses the hardhat account 0 private key.
// const deployerPrivateKey =
//     process.env.DEPLOYER_PRIVATE_KEY ?? "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";

if (!process.env.INFURA_API_KEY) {
  throw new Error("Please set your INFURA_API_KEY in a .env file");
}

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
        holesky: {
            url: process.env.INFURA_API_KEY,
            accounts: [process.env.DEPLOYER_PRIVATE_KEY],
            chainId: 17000
        },
    }
};

export default config;