//SPDX-License-Identifier: MIT
pragma solidity ^0.8.7;

// Used only by the tests in test/Genesis.test.js. Never deploy these.

interface IGenesis {
    function backProject(uint id) external payable returns (bool);
    function requestRefund(uint id) external returns (bool);
}

// A backer that refuses to receive Ether.
contract RejectingBacker {
    function back(address target, uint id) external payable {
        IGenesis(target).backProject{value: msg.value}(id);
    }

    function refund(address target, uint id) external {
        IGenesis(target).requestRefund(id);
    }
}

// A backer that tries to claim again while its refund is being paid.
contract ReentrantBacker {
    address target;
    uint id;
    bool public reentryBlocked;

    function back(address _target, uint _id) external payable {
        target = _target;
        id = _id;
        IGenesis(_target).backProject{value: msg.value}(_id);
    }

    function refund() external {
        IGenesis(target).requestRefund(id);
    }

    receive() external payable {
        try IGenesis(target).requestRefund(id) {} catch {
            reentryBlocked = true;
        }
    }
}
