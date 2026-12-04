// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {MessageHashUtils} from "@openzeppelin/contracts/utils/cryptography/MessageHashUtils.sol";
import {Strings} from "@openzeppelin/contracts/utils/Strings.sol";

/// @notice Linked library for OathFleet: ENS key formats and ENSIP-28 consent. Runs by DELEGATECALL, so
///         `address(this)` is the fleet.
library OathFleetLogic {
    error InvalidLabel();

    /// @dev ENSIP-28 Consent type hash: Consent(bytes32 node,uint256 accountChainId,address account,uint256 expiresAt).
    bytes32 internal constant CONSENT_TYPEHASH = 0x8dff32c14409d396587044aa7663b77f60b1d374ec13710f3f0acdc3a810a94d;

    /// @notice Lowercase letters, digits and hyphens, 1 to 63 characters.
    function checkLabel(string calldata label) external pure {
        bytes calldata raw = bytes(label);
        if (raw.length == 0 || raw.length > 63) revert InvalidLabel();
        for (uint256 i; i < raw.length; ++i) {
            bytes1 c = raw[i];
            if (!((c >= "a" && c <= "z") || (c >= "0" && c <= "9") || c == "-")) revert InvalidLabel();
        }
    }

    /// @notice ENSIP-28 digest. Domain {"ENS Name Owned Accounts", "1", chainId}, no verifying contract.
    function consentDigest(bytes32 node, address account, uint64 expiresAt) public view returns (bytes32) {
        bytes32 domain = keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId)"),
                keccak256("ENS Name Owned Accounts"),
                keccak256("1"),
                block.chainid
            )
        );
        return MessageHashUtils.toTypedDataHash(
            domain, keccak256(abi.encode(CONSENT_TYPEHASH, node, block.chainid, account, uint256(expiresAt)))
        );
    }

    function consentSigner(bytes32 node, address account, uint64 expiresAt, bytes calldata signature)
        external
        view
        returns (address)
    {
        return ECDSA.recover(consentDigest(node, account, expiresAt), signature);
    }

    /// @notice ENSIP-28 records: `accounts[<chain>]` (one 32-byte word per account) and the key for `account`'s
    ///         proof, `accounts[<chain>][<0x lowercase account>]`.
    function accountRecords(address[] storage listedAccounts, address account)
        external
        view
        returns (string memory listKey, bytes memory listed, string memory proofKey)
    {
        string memory chain = Strings.toString(block.chainid);
        for (uint256 i; i < listedAccounts.length; ++i) {
            listed = bytes.concat(listed, abi.encode(listedAccounts[i]));
        }
        listKey = string.concat("accounts[", chain, "]");
        proofKey = string.concat("accounts[", chain, "][", Strings.toHexString(account), "]");
    }

    /// @notice ENSIP-25 key: agent-registration[<ERC-7930 address of this registry>][<label>].
    function registrationKey(string memory label) external view returns (string memory) {
        return string.concat("agent-registration[", _hex(erc7930(address(this))), "][", label, "]");
    }

    /// @notice An EVM address as an ERC-7930 interoperable address (EIP-155 chain, 20-byte address).
    function erc7930(address target) public view returns (bytes memory) {
        bytes memory chainRef;
        for (uint256 id = block.chainid; id != 0; id >>= 8) {
            chainRef = bytes.concat(bytes1(uint8(id)), chainRef);
        }
        return bytes.concat(hex"00010000", bytes1(uint8(chainRef.length)), chainRef, hex"14", bytes20(target));
    }

    function _hex(bytes memory raw) private pure returns (string memory) {
        bytes memory out = new bytes(2 + raw.length * 2);
        bytes16 alphabet = "0123456789abcdef";
        out[0] = "0";
        out[1] = "x";
        for (uint256 i; i < raw.length; ++i) {
            out[2 + i * 2] = alphabet[uint8(raw[i]) >> 4];
            out[3 + i * 2] = alphabet[uint8(raw[i]) & 15];
        }
        return string(out);
    }
}
