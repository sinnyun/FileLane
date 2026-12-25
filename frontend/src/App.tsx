import { ReactFlowProvider } from '@xyflow/react';
import { FileCanvas } from './canvas/FileCanvas';
import { useBackendStatus } from './hooks/useBackendStatus';

export default function App() {
  const backend = useBackendStatus();

  return (
    <ReactFlowProvider>
      <FileCanvas backend={backend} />
    </ReactFlowProvider>
  );
}
