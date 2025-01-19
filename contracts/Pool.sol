// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.10;

import "./PoolOwnership.sol";
import "@openzeppelin/contracts-upgradeable/access/OwnableUpgradeable.sol";
import "@openzeppelin/contracts-upgradeable/proxy/utils/Initializable.sol";

contract Pool is Initializable, OwnableUpgradeable {
    PoolOwnership public ownershipNFT;

    function initialize(PoolOwnership _ownershipNFT) public initializer {
        ownershipNFT = _ownershipNFT;
        __Ownable_init(ownershipNFT.ownerOf(uint160(address(this))));
    }

    function totalStake() public view returns (uint256) {
        return 0;
    }

    function replenish(uint256 amount) public {}

    /**
     * @dev Returns the address of the current owner.
     */
    function owner() public view virtual override returns (address) {
        return ownershipNFT.ownerOf(uint160(address(this)));
    }

    /**
     * @dev Transfers ownership of the contract to a new account (`newOwner`).
     * Internal function without access restriction.
     */
    function _transferOwnership(address newOwner) internal virtual override {
        address oldOwner = owner();
        ownershipNFT.transferFrom(oldOwner, newOwner, uint160(address(this)));
        emit OwnershipTransferred(oldOwner, newOwner);
    }
}
