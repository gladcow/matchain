// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.10;

import "@openzeppelin/contracts/token/ERC721/ERC721.sol";
import "@openzeppelin/contracts/utils/Strings.sol";

contract PoolOwnership is ERC721 {
    using Strings for uint256;
    
    address public owner;
    mapping(uint256 => string) private _tokenURIs;

    event TokenURIUpdated(uint256 indexed tokenId, string newUri);

    /**
    * @dev owner is a pool factory contract
    */
    constructor(address _owner) ERC721("PoolOwnership", "OWNNFT") {
        owner = _owner;
    }


    /**
    * @dev mint new token with pool address as tokenId
    * to is token owner
    * pool is pool contract address,  used as tokenId
    * initialTokenURI is an URL to NFT metadata (JSON with standard name,  description,  image fields)
    */
    function mintPoolNFT(address to, address pool, string memory initialTokenURI) external {
        require(msg.sender == owner, "Only owner can mint");
        uint256 tokenId = uint160(pool);
        _safeMint(to, tokenId);
        if (bytes(initialTokenURI).length > 0) {
            _tokenURIs[tokenId] = initialTokenURI;
            emit TokenURIUpdated(tokenId, initialTokenURI);
        }
    }

    /**
    * @dev Updates an URL to NFT metadata for given token
    */
    function setTokenURI(uint256 tokenId, string memory newUri) external {
        address tokenOwner = ownerOf(tokenId);
        require(
            tokenOwner == _msgSender() || 
            getApproved(tokenId) == _msgSender() || 
            isApprovedForAll(tokenOwner, _msgSender()),
            "Not owner of token"
        );
        _tokenURIs[tokenId] = newUri;
        emit TokenURIUpdated(tokenId, newUri);
    }

    function tokenURI(uint256 tokenId) public view override returns (string memory) {
        ownerOf(tokenId);
        
        string memory customUri = _tokenURIs[tokenId];
        if (bytes(customUri).length > 0) {
            return customUri;
        }
        
        // default URI pattern
        return string(
            abi.encodePacked(
                _baseURI(),
                tokenId.toString(),
                ".json"
            )
        );
    }

    function _baseURI() internal view virtual override returns (string memory) {
        return "https://api.example.com/metadata/";
    }
}