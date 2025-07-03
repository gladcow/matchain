// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.10;

import "@openzeppelin/contracts-upgradeable/proxy/utils/Initializable.sol";
import "@openzeppelin/contracts-upgradeable/access/OwnableUpgradeable.sol";

contract MatchConfig is Initializable, OwnableUpgradeable {
    address public token;
    address public poolFactory;

    // reserve some gap for the future upgrades
    uint256[25] private __reserved;

    event TokenChanged(address oldvalue,  address newValue);
    event PoolFactoryChanged(address oldvalue,  address newValue);

    function initialize(address owner) public initializer {
        __Ownable_init(owner);
    }

    function setToken(address _token) public onlyOwner {
        if (_token == token)
            return;
        address oldValue = token;
        token = _token;
        emit TokenChanged(oldValue, token);
    }

    function setPoolFactory(address _poolFactory) public onlyOwner {
        if (_poolFactory == poolFactory)
            return;
        address oldValue = poolFactory;
        poolFactory = _poolFactory;
        emit PoolFactoryChanged(oldValue, poolFactory);
    }
}

