// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.10;

import "@openzeppelin/contracts/token/ERC721/ERC721.sol";
import "@openzeppelin/contracts/utils/Strings.sol";

interface ITokenURIManagement {
    function setTokenURI(uint256 tokenId, string memory newUri) external;
    event TokenURIUpdated(uint256 indexed tokenId, string newUri);
}

contract PoolOwnership is ERC721, ITokenURIManagement {
    using Strings for uint256;
    
    address public owner;
    mapping(uint256 => string) private _tokenURIs;

    constructor(address _owner) ERC721("PoolOwnership", "OWNNFT") {
        owner = _owner;
    }

    function mintPoolNFT(address to, address pool) external {
        require(msg.sender == owner, "Only owner can mint");
        _safeMint(to, uint160(pool));
    }

    function setTokenURI(uint256 tokenId, string memory newUri) external override {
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