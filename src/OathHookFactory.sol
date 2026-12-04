// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {OathBook} from "./OathBook.sol";
import {OathHook} from "./OathHook.sol";

contract OathHookFactory {
    error IncorrectPermissions();

    function deploy(bytes32 salt, IPoolManager manager, OathBook book, address router)
        external
        returns (OathHook hook)
    {
        hook = new OathHook{salt: salt}(manager, book, router);
        if ((uint160(address(hook)) & Hooks.ALL_HOOK_MASK) != (Hooks.BEFORE_SWAP_FLAG | Hooks.AFTER_SWAP_FLAG)) {
            revert IncorrectPermissions();
        }
    }
}
