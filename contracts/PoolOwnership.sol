// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.10;

import "@openzeppelin/contracts/token/ERC721/ERC721.sol";

contract PoolOwnership is ERC721 {
    address public owner;

    constructor(address _owner) ERC721("PoolOwnership", "OWNNFT") {
        owner = _owner;
    }

    function mintPoolNFT(address to,  address pool) external {
        require(msg.sender == owner, "Only owner can mint");
        _safeMint(to, uint160(pool));
    }

    function _baseURI() internal view virtual override returns (string memory) {
        return "https://api.example.com/metadata/";
    }
}