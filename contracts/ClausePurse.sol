// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

interface IPermit2 {
    function transferFrom(address from, address to, uint160 amount, address token) external;
    function allowance(address owner, address token, address spender)
        external
        view
        returns (uint160 amount, uint48 expiration, uint48 nonce);
}

/// @title ClausePurse
/// @notice The Permit2 spender of one agreement. It can move one token from one payer to one payee, on the seat's
/// word, and nothing else. Each agreement has its own purse, so an allowance given for one agreement can never pay
/// another one. It never holds money.
contract ClausePurse {
    IPermit2 public immutable permit2;
    address public immutable seat;
    address public immutable payer;
    address public immutable payee;
    address public immutable token;

    error NotSeat();

    constructor(IPermit2 permit2_, address payer_, address payee_, address token_) {
        permit2 = permit2_;
        seat = msg.sender;
        payer = payer_;
        payee = payee_;
        token = token_;
    }

    function pull(uint160 amount) external {
        if (msg.sender != seat) revert NotSeat();
        permit2.transferFrom(payer, payee, amount, token);
    }
}
