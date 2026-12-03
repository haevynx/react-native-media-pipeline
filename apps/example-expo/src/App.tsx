import { useCallback, useEffect, useState } from 'react';
import { Pressable, SafeAreaView, ScrollView, StyleSheet, Text, View } from 'react-native';
import {
  createMediaPipeline,
  type MediaJob,
  type PlatformCapabilities,
  type ReconciliationReport,
  redactErrorMessage,
  usePipelineQueue,
} from 'react-native-media-pipeline';

const pipeline = createMediaPipeline({
  pipelineId: 'example-expo',
  concurrency: 3,
  prepareConcurrency: 2,
  background: {
    enabled: true,
    androidNotification: {
      channelId: 'media_uploads',
      title: 'Uploading media',
      text: 'Your uploads continue in the background',
    },
  },
  resolveRequest: async (job) => ({
    url: job.destination.url ?? 'https://uploads.example.test/v1/expo',
    method: job.destination.method ?? 'POST',
    headers: {
      Authorization: 'Bearer expo-ephemeral-token',
    },
  }),
});

export function App() {
  const { jobs, progressByJobId, activeCount, enqueue, cancel, retry } = usePipelineQueue(pipeline);
  const [capabilities, setCapabilities] = useState<PlatformCapabilities | null>(null);
  const [report, setReport] = useState<ReconciliationReport | null>(null);
  const [lastLog, setLastLog] = useState<string>('Ready');

  useEffect(() => {
    const unsubscribers = [
      pipeline.on('status_changed', ({ jobId, from, to }) => {
        setLastLog(`${jobId}: ${from} -> ${to}`);
      }),
      pipeline.on('failed', ({ job, error }) => {
        setLastLog(`Failed ${job.id}: ${redactErrorMessage(error.message)}`);
      }),
    ];

    void (async () => {
      setReport(await pipeline.initialize());
      setCapabilities(await pipeline.getCapabilities());
    })();

    return () => {
      for (const unsubscribe of unsubscribers) {
        unsubscribe();
      }
    };
  }, []);

  const enqueueSample = useCallback(async () => {
    await enqueue({
      source: {
        uri: `file:///data/user/0/com.mediapipeline.example.expo/files/photo-${Date.now()}.jpg`,
        fileName: `expo-photo-${Date.now() % 10000}.jpg`,
        mimeType: 'image/jpeg',
      },
      destination: {
        url: 'https://uploads.example.test/v1/expo',
        method: 'POST',
        uploadType: 'multipart',
        fieldName: 'file',
      },
    });
  }, [enqueue]);

  const renderJobRow = (job: MediaJob) => {
    const progress = progressByJobId[job.id];
    const pct = Math.round((progress?.fraction ?? (job.status === 'completed' ? 1 : 0)) * 100);
    const canCancel =
      job.status === 'queued' ||
      job.status === 'preparing' ||
      job.status === 'ready' ||
      job.status === 'uploading' ||
      job.status === 'retry_wait';

    return (
      <View key={job.id} style={styles.jobCard}>
        <View style={styles.jobTop}>
          <Text style={styles.jobName}>{job.source.fileName}</Text>
          <Text style={styles.jobStatus}>
            {job.status} · {pct}%
          </Text>
        </View>
        <View style={styles.progressTrack}>
          <View style={[styles.progressFill, { width: `${pct}%` }]} />
        </View>
        <View style={styles.row}>
          {job.status === 'failed' ? (
            <Pressable style={styles.smallBtn} onPress={() => void retry(job.id)}>
              <Text style={styles.buttonText}>Retry</Text>
            </Pressable>
          ) : null}
          {canCancel ? (
            <Pressable style={styles.cancelBtn} onPress={() => void cancel(job.id)}>
              <Text style={styles.buttonText}>Cancel</Text>
            </Pressable>
          ) : null}
        </View>
      </View>
    );
  };

  return (
    <SafeAreaView style={styles.container}>
      <ScrollView contentContainerStyle={styles.content}>
        <Text style={styles.title}>react-native-media-pipeline (Expo Dev Build)</Text>
        <Text style={styles.subtitle}>
          Active: {activeCount} · Total persisted: {jobs.length}
        </Text>
        <View style={styles.row}>
          <Pressable style={styles.button} onPress={() => void enqueueSample()}>
            <Text style={styles.buttonText}>Enqueue Sample</Text>
          </Pressable>
          <Pressable
            style={styles.button}
            onPress={() => void pipeline.reconcile().then(setReport)}
          >
            <Text style={styles.buttonText}>Reconcile</Text>
          </Pressable>
        </View>
        <Text style={styles.mono}>Last event: {lastLog}</Text>
        <Text style={styles.mono}>Capabilities: {JSON.stringify(capabilities)}</Text>
        <Text style={styles.mono}>Reconcile: {JSON.stringify(report)}</Text>
        {jobs.map(renderJobRow)}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#0b1120' },
  content: { padding: 16, gap: 10 },
  title: { color: '#f8fafc', fontSize: 18, fontWeight: '700' },
  subtitle: { color: '#94a3b8', fontSize: 13 },
  row: { flexDirection: 'row', gap: 8 },
  button: {
    backgroundColor: '#2563eb',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 6,
  },
  smallBtn: {
    backgroundColor: '#059669',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 6,
  },
  cancelBtn: {
    backgroundColor: '#dc2626',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 6,
  },
  buttonText: { color: '#ffffff', fontWeight: '600', fontSize: 12 },
  mono: { color: '#cbd5e1', fontSize: 11, fontFamily: 'monospace' },
  jobCard: {
    backgroundColor: '#111827',
    borderRadius: 10,
    padding: 12,
    gap: 8,
    borderWidth: 1,
    borderColor: '#1e293b',
  },
  jobTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  jobName: { color: '#f8fafc', fontSize: 13, fontWeight: '600' },
  jobStatus: { color: '#38bdf8', fontSize: 12, fontFamily: 'monospace' },
  progressTrack: { height: 6, borderRadius: 99, backgroundColor: '#1e293b', overflow: 'hidden' },
  progressFill: { height: '100%', backgroundColor: '#3b82f6' },
});

export default App;
