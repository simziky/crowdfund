//SPDX-License-Identifier: MIT
pragma solidity ^0.8.7;

// Hardened version of the "Genesis" crowdfunding contract by Gospel Darlington
// (https://github.com/Daltonic/genesis). Changes from the original:
//   - backers claim their own refund, once, and only from a failed or deleted project
//   - the creator withdraws a funded project; the platform fee is withdrawn separately
//   - no donations after the deadline; the deadline is locked after the first donation
//   - the platform fee is capped and fixed for each project when it is created

import "@openzeppelin/contracts/security/ReentrancyGuard.sol";

contract Genesis is ReentrancyGuard {
    uint public constant MAX_TAX = 5; // per cent
    uint public constant MAX_DURATION = 365 days;

    address public owner;
    uint public projectTax;
    uint public projectCount;
    uint public feesCollected;
    statsStruct public stats;
    projectStruct[] projects;

    mapping(uint => backerStruct[]) backersOf;
    // Position of a backer in backersOf[id], plus one. Zero means "not a backer".
    mapping(uint => mapping(address => uint)) backerIndex;

    enum statusEnum {
        OPEN,
        APPROVED,
        REVERTED,
        DELETED,
        PAIDOUT
    }

    struct statsStruct {
        uint totalProjects;
        uint totalBacking;
        uint totalDonations;
    }

    struct backerStruct {
        address owner;
        uint contribution;
        uint timestamp;
        bool refunded;
    }

    struct projectStruct {
        uint id;
        address owner;
        string title;
        string description;
        string imageURL;
        uint cost;
        uint raised;
        uint timestamp;
        uint expiresAt;
        uint backers;
        uint tax;
        statusEnum status;
    }

    event Action (
        uint256 id,
        string actionType,
        address indexed executor,
        uint256 timestamp
    );
    event Donated(uint256 indexed id, address indexed backer, uint256 amount);
    event Refunded(uint256 indexed id, address indexed backer, uint256 amount);
    event PaidOut(uint256 indexed id, address indexed creator, uint256 amount, uint256 fee);
    event TaxChanged(uint256 taxPct);
    event FeesWithdrawn(address indexed owner, uint256 amount);

    modifier ownerOnly() {
        require(msg.sender == owner, "Owner reserved only");
        _;
    }

    modifier exists(uint id) {
        require(id < projects.length, "Project not found");
        _;
    }

    constructor(uint _projectTax) {
        require(_projectTax <= MAX_TAX, "Tax above maximum");
        owner = msg.sender;
        projectTax = _projectTax;
    }

    function createProject(
        string memory title,
        string memory description,
        string memory imageURL,
        uint cost,
        uint expiresAt
    ) public returns (bool) {
        requireText(title, description, imageURL);
        requireDeadline(expiresAt);
        require(cost > 0 ether, "Cost cannot be zero");

        uint id = projectCount++;

        projectStruct memory project;
        project.id = id;
        project.owner = msg.sender;
        project.title = title;
        project.description = description;
        project.imageURL = imageURL;
        project.cost = cost;
        project.timestamp = block.timestamp;
        project.expiresAt = expiresAt;
        project.tax = projectTax;

        projects.push(project);
        stats.totalProjects += 1;

        emit Action(id, "PROJECT CREATED", msg.sender, block.timestamp);
        return true;
    }

    function updateProject(
        uint id,
        string memory title,
        string memory description,
        string memory imageURL,
        uint expiresAt
    ) public exists(id) returns (bool) {
        projectStruct storage project = projects[id];
        require(msg.sender == project.owner, "Unauthorized Entity");
        require(project.status == statusEnum.OPEN, "Project no longer opened");
        requireText(title, description, imageURL);

        if (expiresAt != project.expiresAt) {
            require(project.backers == 0, "Deadline locked after first donation");
            requireDeadline(expiresAt);
            project.expiresAt = expiresAt;
        }

        project.title = title;
        project.description = description;
        project.imageURL = imageURL;

        emit Action(id, "PROJECT UPDATED", msg.sender, block.timestamp);
        return true;
    }

    // Closes an open project. Backers then collect their money with requestRefund.
    function deleteProject(uint id) public exists(id) returns (bool) {
        projectStruct storage project = projects[id];
        require(project.status == statusEnum.OPEN, "Project no longer opened");
        require(msg.sender == project.owner, "Unauthorized Entity");

        project.status = statusEnum.DELETED;

        emit Action(id, "PROJECT DELETED", msg.sender, block.timestamp);
        return true;
    }

    function backProject(uint id) public payable exists(id) returns (bool) {
        projectStruct storage project = projects[id];
        require(msg.value > 0 ether, "Ether must be greater than zero");
        require(project.status == statusEnum.OPEN, "Project no longer opened");
        require(block.timestamp < project.expiresAt, "Project expired");

        uint index = backerIndex[id][msg.sender];
        if (index == 0) {
            backersOf[id].push(
                backerStruct(msg.sender, msg.value, block.timestamp, false)
            );
            backerIndex[id][msg.sender] = backersOf[id].length;
            project.backers += 1;
            stats.totalBacking += 1;
        } else {
            backerStruct storage backer = backersOf[id][index - 1];
            backer.contribution += msg.value;
            backer.timestamp = block.timestamp;
        }

        project.raised += msg.value;
        stats.totalDonations += msg.value;

        emit Donated(id, msg.sender, msg.value);
        emit Action(id, "PROJECT BACKED", msg.sender, block.timestamp);

        if (project.raised >= project.cost) {
            project.status = statusEnum.APPROVED;
            emit Action(id, "PROJECT APPROVED", msg.sender, block.timestamp);
        }
        return true;
    }

    // Pays the caller back their own contribution, once, if the project was
    // deleted or its deadline passed before the goal was reached.
    function requestRefund(uint id) public nonReentrant exists(id) returns (bool) {
        projectStruct storage project = projects[id];

        if (project.status == statusEnum.OPEN && block.timestamp >= project.expiresAt) {
            project.status = statusEnum.REVERTED;
            emit Action(id, "PROJECT REVERTED", msg.sender, block.timestamp);
        }
        require(
            project.status == statusEnum.REVERTED ||
            project.status == statusEnum.DELETED,
            "Project not marked as revert or delete"
        );

        uint index = backerIndex[id][msg.sender];
        require(index != 0, "Not a backer");
        backerStruct storage backer = backersOf[id][index - 1];
        require(!backer.refunded, "Already refunded");

        uint amount = backer.contribution;
        backer.refunded = true;
        backer.timestamp = block.timestamp;
        stats.totalBacking -= 1;
        stats.totalDonations -= amount;

        emit Refunded(id, msg.sender, amount);
        payTo(msg.sender, amount);
        return true;
    }

    // Sends a funded project's money to its creator, less the platform fee.
    function payOutProject(uint id) public nonReentrant exists(id) returns (bool) {
        projectStruct storage project = projects[id];
        require(project.status == statusEnum.APPROVED, "Project not APPROVED");
        require(
            msg.sender == project.owner ||
            msg.sender == owner,
            "Unauthorized Entity"
        );

        uint fee = (project.raised * project.tax) / 100;
        uint amount = project.raised - fee;
        project.status = statusEnum.PAIDOUT;
        feesCollected += fee;

        emit PaidOut(id, project.owner, amount, fee);
        emit Action(id, "PROJECT PAID OUT", msg.sender, block.timestamp);
        payTo(project.owner, amount);
        return true;
    }

    function withdrawFees() public nonReentrant ownerOnly {
        uint amount = feesCollected;
        require(amount > 0, "No fees to withdraw");
        feesCollected = 0;

        emit FeesWithdrawn(owner, amount);
        payTo(owner, amount);
    }

    // Applies to projects created from now on; existing projects keep their fee.
    function changeTax(uint _taxPct) public ownerOnly {
        require(_taxPct <= MAX_TAX, "Tax above maximum");
        projectTax = _taxPct;
        emit TaxChanged(_taxPct);
    }

    function getProject(uint id) public view exists(id) returns (projectStruct memory) {
        return projects[id];
    }

    function getProjects() public view returns (projectStruct[] memory) {
        return projects;
    }

    function getBackers(uint id) public view returns (backerStruct[] memory) {
        return backersOf[id];
    }

    function requireText(
        string memory title,
        string memory description,
        string memory imageURL
    ) internal pure {
        require(bytes(title).length > 0, "Title cannot be empty");
        require(bytes(description).length > 0, "Description cannot be empty");
        require(bytes(imageURL).length > 0, "ImageURL cannot be empty");
    }

    function requireDeadline(uint expiresAt) internal view {
        require(expiresAt > block.timestamp, "Deadline must be in the future");
        require(expiresAt <= block.timestamp + MAX_DURATION, "Deadline too far away");
    }

    function payTo(address to, uint256 amount) internal {
        (bool success, ) = payable(to).call{value: amount}("");
        require(success, "Transfer failed");
    }
}
