import { buildModule } from "@nomicfoundation/hardhat-ignition/modules";

const MATModule = buildModule("MATModule", (m) => {
    const token = m.contract("MATToken", []);

    return { token };
});

export default MATModule;
