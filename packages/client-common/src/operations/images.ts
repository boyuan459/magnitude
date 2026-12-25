import { Images as Rpcs } from "@magnitudedev/sdk";
import { Group, QueryClient } from "@magnitudedev/effect-query";
import { mutation, query } from "./bind";

const GetComfyConnection = query(Rpcs.getComfyConnection, (client) => client.images.getComfyConnection, { staleTime: Infinity });
const synchronizeConnection = QueryClient.invalidate(GetComfyConnection.match({}));
const ConnectComfy = mutation(Rpcs.connectComfy, (client) => client.images.connectComfy, { synchronize: () => synchronizeConnection });
const ResetComfyAddress = mutation(Rpcs.resetComfyAddress, (client) => client.images.resetComfyAddress, { synchronize: () => synchronizeConnection });
const SetComfyModelsFolder = mutation(Rpcs.setComfyModelsFolder, (client) => client.images.setComfyModelsFolder, { synchronize: () => synchronizeConnection });

export const Images = Group.make({ GetComfyConnection, ConnectComfy, ResetComfyAddress, SetComfyModelsFolder });
