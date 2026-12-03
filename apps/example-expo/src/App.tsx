import { useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, SafeAreaView, ScrollView, StyleSheet, Text, View } from 'react-native';
import {
  createMediaPipeline,
  type MediaJob,
  type MediaPipeline,
  type PlatformCapabilities,
  type ReconciliationReport,
  redactErrorMessage,
} from 'react-native-media-pipeline';

export function App() {
  const pipelineRef = useRef<MediaPipeline | null>(null);
  const [jobs, setJobs] = useState<MediaJob[]>([]);
  const [capabilities, setCapabilities] = useState<PlatformCapabilities | null>(null);
  const [report, setReport] = useState<ReconciliationReport | null>(null);
  const [lastLog, setLastLog] = useState<string>('Ready');

  const refresh = useCallback(async () => {
    const pipeline = pipelineRef.current;
    if (!pipeline) {
      return;
    }
    setJobs(await pipeline.listJobs());
  }, []);

  useEffect(() => {
    const pipeline = createMediaPipeline({
      pipelineId: 'example-expo',
      concurrency: 2,
      resolveRequest: async (job) => ({
        url: job.destination.url ?? 'https://uploads.example.test/v1/expo',
        method: job.destination.method ?? 'POST',
        headers: {
          Authorization: 'Bearer expo-ephemeral-token',
        },
      }),
    });
    pipelineRef.current = pipeline;

    const unsubscribers = [
      pipeline.on('status_changed', ({ jobId, from, to }) => {
        setLastLog(`${jobId}: ${from} -> ${to}`);
        void refresh();
      }),
      pipeline.on('failed', ({ job, error }) => {
        setLastLog(`Failed ${job.id}: ${redactErrorMessage(error.message)}`);
        void refresh();
      }),
    ];

    void (async () => {
      setReport(await pipeline.initialize());
      setCapabilities(await pipeline.getCapabilities());
      await refresh();
    })();

    return () => {
      for (const unsubscribe of unsubscribers) {
        unsubscribe();
      }
      void pipeline.dispose();
    };
  }, [refresh]);

  const enqueueSample = useCallback(async () => {
    await pipelineRef.current?.enqueue({
      source: {
        uri: `file:///data/user/0/com.mediapipeline.example.expo/files/photo-${Date.now()}.jpg`,
        fileName: 'expo-photo.jpg',
        mimeType: 'image/jpeg',
      },
      destination: {
        url: 'https://uploads.example.test/v1/expo',
        method: 'POST',
        uploadType: 'multipart',
        fieldName: 'file',
      },
    });
  }, []);

  return (
    <SafeAreaView style={styles.container}>
      <ScrollView contentContainerStyle={styles.content}>
        <Text style={styles.title}>react-native-media-pipeline (Expo SDK &ge; 52 Dev Build)</Text>
        <View style={styles.row}>
          <Pressable style={styles.button} onPress={() => void enqueueSample()}>
            <Text style={styles.buttonText}>Enqueue Sample</Text>
          </Pressable>
          <Pressable
            style={styles.button}
            onPress={() => void pipelineRef.current?.reconcile().then(setReport)}
          >
            <Text style={styles.buttonText}>Reconcile</Text>
          </Pressable>
        </View>
        <Text style={styles.mono}>Last event: {lastLog}</Text>
        <Text style={styles.mono}>Capabilities: {JSON.stringify(capabilities)}</Text>
        <Text style={styles.mono}>Reconcile: {JSON.stringify(report)}</Text>
        <Text style={styles.mono}>Jobs: {jobs.length}</Text>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#111827' },
  content: { padding: 16, gap: 10 },
  title: { color: '#f9fafb', fontSize: 18, fontWeight: '700' },
  row: { flexDirection: 'row', gap: 8 },
  button: {
    backgroundColor: '#0ea5e9',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 6,
  },
  buttonText: { color: '#ffffff', fontWeight: '600', fontSize: 12 },
  mono: { color: '#d1d5db', fontSize: 11, fontFamily: 'monospace' },
});

export default App;
