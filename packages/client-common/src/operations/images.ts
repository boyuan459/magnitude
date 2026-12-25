import { Images as Rpcs, type WorkflowId } from "@magnitudedev/sdk";
import { Effect } from "effect";
import { Group, QueryClient } from "@magnitudedev/effect-query";
import { mutation, query, streamQuery } from "./bind";

const GetComfyConnection = query(Rpcs.getComfyConnection, (client) => client.images.getComfyConnection, { staleTime: Infinity });
const synchronizeConnection = QueryClient.invalidate(GetComfyConnection.match({}));
const ConnectComfy = mutation(Rpcs.connectComfy, (client) => client.images.connectComfy, { synchronize: () => synchronizeConnection });
const ResetComfyAddress = mutation(Rpcs.resetComfyAddress, (client) => client.images.resetComfyAddress, { synchronize: () => synchronizeConnection });
const SetComfyModelsFolder = mutation(Rpcs.setComfyModelsFolder, (client) => client.images.setComfyModelsFolder, { synchronize: () => synchronizeConnection });

const ListWorkflows = query(Rpcs.listWorkflows, (client) => client.images.listWorkflows, { staleTime: Infinity });
const GetWorkflow = query(Rpcs.getWorkflow, (client) => client.images.getWorkflow, { staleTime: Infinity });
const synchronizeWorkflow = ({ id }: { readonly id: WorkflowId }) =>
  Effect.zipRight(QueryClient.invalidate(GetWorkflow.match({ id })), QueryClient.invalidate(ListWorkflows.match({})));
const EditWorkflow = mutation(Rpcs.editWorkflow, (client) => client.images.editWorkflow, { synchronize: synchronizeWorkflow });
const UndoWorkflow = mutation(Rpcs.undoWorkflow, (client) => client.images.undoWorkflow, { synchronize: synchronizeWorkflow });
const ResetWorkflow = mutation(Rpcs.resetWorkflow, (client) => client.images.resetWorkflow, { synchronize: synchronizeWorkflow });

const StartImageRun = mutation(Rpcs.startImageRun, (client) => client.images.startImageRun);
const CancelImageRun = mutation(Rpcs.cancelImageRun, (client) => client.images.cancelImageRun);
const WatchImageRun = streamQuery(Rpcs.watchImageRun, (client) => client.images.watchImageRun, { reduce: (_, next) => next });
const ListImages = query(Rpcs.listImages, (client) => client.images.listImages, { staleTime: Infinity });
/** A saved image never changes. */
const GetImage = query(Rpcs.getImage, (client) => client.images.getImage, { staleTime: Infinity });
const DeleteImage = mutation(Rpcs.deleteImage, (client) => client.images.deleteImage, { synchronize: () => QueryClient.invalidate(ListImages.match()) });

const ListImageModels = query(Rpcs.listImageModels, (client) => client.images.listImageModels, { staleTime: Infinity });
const WatchModelFiles = streamQuery(Rpcs.watchModelFiles, (client) => client.images.watchModelFiles, { reduce: (_, next) => next });
const DownloadModelFile = mutation(Rpcs.downloadModelFile, (client) => client.images.downloadModelFile);
const CancelModelFile = mutation(Rpcs.cancelModelFile, (client) => client.images.cancelModelFile);
const ListDownloadedImageModels = query(Rpcs.listDownloadedImageModels, (client) => client.images.listDownloadedImageModels, { staleTime: Infinity });
const DeleteModelFile = mutation(Rpcs.deleteModelFile, (client) => client.images.deleteModelFile, { synchronize: () => QueryClient.invalidate(ListDownloadedImageModels.match({})) });

export const Images = Group.make({
  GetComfyConnection, ConnectComfy, ResetComfyAddress, SetComfyModelsFolder,
  ListWorkflows, GetWorkflow, EditWorkflow, UndoWorkflow, ResetWorkflow,
  StartImageRun, CancelImageRun, WatchImageRun, ListImages, GetImage, DeleteImage,
  ListImageModels, WatchModelFiles, DownloadModelFile, CancelModelFile, ListDownloadedImageModels, DeleteModelFile,
});
