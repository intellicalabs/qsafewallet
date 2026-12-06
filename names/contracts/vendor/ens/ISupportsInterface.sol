// SPDX-License-Identifier: MIT
// Vendored unchanged from https://github.com/ensdomains/ens-contracts/blob/v0.0.8/contracts/resolvers/ISupportsInterface.sol
pragma solidity ^0.8.4;

interface ISupportsInterface {
    function supportsInterface(bytes4 interfaceID) external pure returns(bool);
}