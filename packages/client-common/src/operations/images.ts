import { Images as Rpcs, type WorkflowView } from "@magnitudedev/sdk";
import { Effect } from "effect";
import { Group, QueryClient } from "@magnitudedev/effect-query";
import { mutation, query } from "./bind";

const GetComfyConnection = query(Rpcs.getComfyConnection, (client) => client.images.getComfyConnection, { staleTime: Infinity });
const synchronizeConnection = QueryClient.invalidate(GetComfyConnection.match({}));
const ConnectComfy = mutation(Rpcs.connectComfy, (client) => client.images.connectComfy, { synchronize: () => synchronizeConnection });
const ResetComfyAddress = mutation(Rpcs.resetComfyAddress, (client) => client.images.resetComfyAddress, { synchronize: () => synchronizeConnection });
const SetComfyModelsFolder = mutation(Rpcs.setComfyModelsFolder, (client) => client.images.setComfyModelsFolder, { synchronize: () => synchronizeConnection });

const ListWorkflows = query(Rpcs.listWorkflows, (client) => client.images.listWorkflows, { staleTime: Infinity });
const GetWorkflow = query(Rpcs.getWorkflow, (client) => client.images.getWorkflow, { staleTime: Infinity });
/** Shows the changed workflow at once, so a field never falls back to its old value. */
const synchronizeWorkflow = (view: WorkflowView) => Effect.zipRight(
  QueryClient.setData(GetWorkflow, { id: view.id }, () => view),
  QueryClient.invalidate(ListWorkflows.match({})),
);
const EditWorkflow = mutation(Rpcs.editWorkflow, (client) => client.images.editWorkflow, { synchronize: synchronizeWorkflow });
const UndoWorkflow = mutation(Rpcs.undoWorkflow, (client) => client.images.undoWorkflow, { synchronize: synchronizeWorkflow });
const ResetWorkflow = mutation(Rpcs.resetWorkflow, (client) => client.images.resetWorkflow, { synchronize: synchronizeWorkflow });
const ImportWorkflow = mutation(Rpcs.importWorkflow, (client) => client.images.importWorkflow, { synchronize: synchronizeWorkflow });
const RenameWorkflow = mutation(Rpcs.renameWorkflow, (client) => client.images.renameWorkflow, { synchronize: synchronizeWorkflow });
const DeleteWorkflow = mutation(Rpcs.deleteWorkflow, (client) => client.images.deleteWorkflow, { synchronize: () => QueryClient.invalidate(ListWorkflows.match({})) });

const StartImageRun = mutation(Rpcs.startImageRun, (client) => client.images.startImageRun);
const CancelImageRun = mutation(Rpcs.cancelImageRun, (client) => client.images.cancelImageRun);
const GetImageRun = query(Rpcs.getImageRun, (client) => client.images.getImageRun, { staleTime: Infinity });
const ListImages = query(Rpcs.listImages, (client) => client.images.listImages, { staleTime: Infinity });
/** A saved image never changes. */
const GetImage = query(Rpcs.getImage, (client) => client.images.getImage, { staleTime: Infinity });
const DeleteImage = mutation(Rpcs.deleteImage, (client) => client.images.deleteImage, { synchronize: () => QueryClient.invalidate(ListImages.match()) });

const AddPicture = mutation(Rpcs.addPicture, (client) => client.images.addPicture);
/** A picture is named by its content. */
const GetPicture = query(Rpcs.getPicture, (client) => client.images.getPicture, { staleTime: Infinity });

const ListImageModels = query(Rpcs.listImageModels, (client) => client.images.listImageModels, { staleTime: Infinity });
const GetModelFiles = query(Rpcs.getModelFiles, (client) => client.images.getModelFiles, { staleTime: Infinity });
const DownloadModelFile = mutation(Rpcs.downloadModelFile, (client) => client.images.downloadModelFile);
const CancelModelFile = mutation(Rpcs.cancelModelFile, (client) => client.images.cancelModelFile);
const ListDownloadedImageModels = query(Rpcs.listDownloadedImageModels, (client) => client.images.listDownloadedImageModels, { staleTime: Infinity });
const DeleteModelFile = mutation(Rpcs.deleteModelFile, (client) => client.images.deleteModelFile, { synchronize: () => QueryClient.invalidate(ListDownloadedImageModels.match({})) });

/** The answer being written is only in the service, so a page that comes back asks again. */
const GetAssistantConversation = query(Rpcs.getAssistantConversation, (client) => client.images.getAssistantConversation);
const SendAssistantMessage = mutation(Rpcs.sendAssistantMessage, (client) => client.images.sendAssistantMessage, { synchronize: () => QueryClient.invalidate(GetAssistantConversation.match()) });
const StopAssistant = mutation(Rpcs.stopAssistant, (client) => client.images.stopAssistant, { synchronize: () => QueryClient.invalidate(GetAssistantConversation.match()) });
/** Chatting changes which model was used last. */
const GetAssistantModels = query(Rpcs.getAssistantModels, (client) => client.images.getAssistantModels);
const SetAssistantModel = mutation(Rpcs.setAssistantModel, (client) => client.images.setAssistantModel, { synchronize: () => QueryClient.invalidate(GetAssistantModels.match({})) });

export const Images = Group.make({
  GetComfyConnection, ConnectComfy, ResetComfyAddress, SetComfyModelsFolder,
  ListWorkflows, GetWorkflow, EditWorkflow, UndoWorkflow, ResetWorkflow, ImportWorkflow, RenameWorkflow, DeleteWorkflow,
  StartImageRun, CancelImageRun, GetImageRun, ListImages, GetImage, DeleteImage, AddPicture, GetPicture,
  ListImageModels, GetModelFiles, DownloadModelFile, CancelModelFile, ListDownloadedImageModels, DeleteModelFile,
  GetAssistantConversation, SendAssistantMessage, StopAssistant, GetAssistantModels, SetAssistantModel,
});
