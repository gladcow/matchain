import { loadFixture } from "@nomicfoundation/hardhat-toolbox/network-helpers";
import { expect } from "chai";
import hre from "hardhat";
import type { PoolOwnership } from "../typechain-types/contracts/PoolOwnership";
import type { PoolOwnership__factory } from "../typechain-types/factories/contracts/PoolOwnership__factory";
import { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";

describe("PoolOwnership", function () {
    async function deployFixture() {
        const [owner, poolOwner, otherAccount] = await hre.ethers.getSigners();

        const PoolOwnershipFactory = await hre.ethers.getContractFactory("PoolOwnership") as PoolOwnership__factory;
        const mockPool = await PoolOwnershipFactory.deploy(owner.address);
        await mockPool.waitForDeployment();
        const poolAddress = await mockPool.getAddress();

        const poolOwnership = await PoolOwnershipFactory.deploy(owner.address);
        await poolOwnership.waitForDeployment();

        return { poolOwnership, owner, poolOwner, otherAccount, poolAddress };
    }

    describe("NFT Minting", function () {
        it("Should set initial URI when minting", async function () {
            const { poolOwnership, poolOwner, poolAddress } = await loadFixture(deployFixture);
            const initialURI = "ipfs://QmInitialMetadata";

            await poolOwnership.mintPoolNFT(poolOwner.address, poolAddress, initialURI);
            expect(await poolOwnership.tokenURI(BigInt(poolAddress))).to.equal(initialURI);
        });


        it("Should allow contract owner to mint NFT", async function () {
            const { poolOwnership, poolOwner, poolAddress } = await loadFixture(deployFixture);

            await expect(poolOwnership.mintPoolNFT(poolOwner.address, poolAddress, ""))
                .to.not.be.reverted;

            expect(await poolOwnership.ownerOf(BigInt(poolAddress)))
                .to.equal(poolOwner.address);
        });

        it("Should not allow non-owner to mint NFT", async function () {
            const { poolOwnership, otherAccount, poolOwner, poolAddress } = await loadFixture(deployFixture);

            await expect(poolOwnership.connect(otherAccount).mintPoolNFT(poolOwner.address, poolAddress, ""))
                .to.be.revertedWith("Only owner can mint");
        });
    });

    describe("Token URI Management", function () {
        interface TestContext {
            poolOwnership: PoolOwnership;
            owner: HardhatEthersSigner;
            poolOwner: HardhatEthersSigner;
            otherAccount: HardhatEthersSigner;
            poolAddress: string;
            tokenId: bigint;
        }

        async function mintTokenFixture(): Promise<TestContext> {
            const { poolOwnership, owner, poolOwner, otherAccount, poolAddress } = await deployFixture();
            await poolOwnership.mintPoolNFT(poolOwner.address, poolAddress, "");
            const tokenId = BigInt(poolAddress);

            return { 
                poolOwnership, 
                owner, 
                poolOwner, 
                otherAccount, 
                poolAddress,
                tokenId 
            };
        }

        it("Should return default URI pattern for newly minted token", async function () {
            const { poolOwnership, tokenId } = await loadFixture(mintTokenFixture);
            
            const baseURI = "https://api.example.com/metadata/";
            const expectedURI = `${baseURI}${tokenId.toString()}.json`;
            
            expect(await poolOwnership.tokenURI(tokenId)).to.equal(expectedURI);
        });

        it("Should allow token owner to set custom URI", async function () {
            const { poolOwnership, poolOwner, tokenId } = await loadFixture(mintTokenFixture);
            
            const newURI = "ipfs://QmCustomMetadata";
            await expect(poolOwnership.connect(poolOwner).setTokenURI(tokenId, newURI))
                .to.not.be.reverted;
            
            expect(await poolOwnership.tokenURI(tokenId)).to.equal(newURI);
        });

        it("Should emit TokenURIUpdated event when URI is set", async function () {
            const { poolOwnership, poolOwner, tokenId } = await loadFixture(mintTokenFixture);
            
            const newURI = "ipfs://QmCustomMetadata";
            await expect(poolOwnership.connect(poolOwner).setTokenURI(tokenId, newURI))
                .to.emit(poolOwnership, "TokenURIUpdated")
                .withArgs(tokenId, newURI);
        });

        it("Should not allow non-owner to set URI", async function () {
            const { poolOwnership, otherAccount, tokenId } = await loadFixture(mintTokenFixture);
            
            const newURI = "ipfs://QmCustomMetadata";
            await expect(poolOwnership.connect(otherAccount).setTokenURI(tokenId, newURI))
                .to.be.revertedWith("Not owner of token");
        });

        it("Should revert when trying to set URI for non-existent token", async function () {
            const { poolOwnership, otherAccount } = await loadFixture(mintTokenFixture);
            
            const nonExistentTokenId = BigInt(otherAccount.address);
            const newURI = "ipfs://QmCustomMetadata";
            
            await expect(poolOwnership.connect(otherAccount).setTokenURI(nonExistentTokenId, newURI))
                .to.be.revertedWithCustomError(poolOwnership, "ERC721NonexistentToken");
        });

        it("Should allow approved address to set URI", async function () {
            const { poolOwnership, poolOwner, otherAccount, tokenId } = await loadFixture(mintTokenFixture);
            
            const newURI = "ipfs://QmCustomMetadata";
            await poolOwnership.connect(poolOwner).approve(otherAccount.address, tokenId);
            
            await expect(poolOwnership.connect(otherAccount).setTokenURI(tokenId, newURI))
                .to.not.be.reverted;
            
            expect(await poolOwnership.tokenURI(tokenId)).to.equal(newURI);
        });

        it("Should allow approved operator to set URI", async function () {
            const { poolOwnership, poolOwner, otherAccount, tokenId } = await loadFixture(mintTokenFixture);
            
            const newURI = "ipfs://QmCustomMetadata";
            await poolOwnership.connect(poolOwner).setApprovalForAll(otherAccount.address, true);
            
            await expect(poolOwnership.connect(otherAccount).setTokenURI(tokenId, newURI))
                .to.not.be.reverted;
            
            expect(await poolOwnership.tokenURI(tokenId)).to.equal(newURI);
        });
    });
});