import { createImageProcessor } from '@rn-media-pipeline/processor-image';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, SafeAreaView, ScrollView, StyleSheet, Text, View } from 'react-native';
import {
  createMediaPipeline,
  MediaPipelineError,
  type MediaJob,
  type MediaPipeline,
  type PlatformCapabilities,
  type ReconciliationReport,
  redactErrorMessage,
  redactHeaders,
  redactUrl,
} from 'react-native-media-pipeline';

export interface JobProgressState {
  bytesSent: number;
  totalBytes: number;
  fraction: number;
}

export interface DiagnosticEntry {
  timestamp: number;
  event: string;
  detail: string;
}

const DEFAULT_UPLOAD_ENDPOINT = 'https://uploads.example.test/v1/media';

export function createBareExamplePipeline(
  endpoint = DEFAULT_UPLOAD_ENDPOINT,
  enableImageProcessing = true,
): MediaPipeline {
  return createMediaPipeline({
    pipelineId: 'example-bare',
    concurrency: 2,
    prepareConcurrency: 2,
    background: {
      enabled: true,
      iosDiscretionary: false,
      androidNotification: {
        channelId: 'example_media_uploads',
        title: 'Uploading media',
        text: 'Background media upload in progress',
      },
    },
    processors: enableImageProcessing
      ? [
          createImageProcessor({
            maxWidth: 1920,
            maxHeight: 1920,
            quality: 0.82,
            format: 'jpeg',
            exifPolicy: 'strip',
          }),
        ]
      : [],
    retry: {
      maxAttempts: 3,
      initialDelayMs: 500,
      maxDelayMs: 5_000,
      backoff: 'exponential',
    },
    resolveRequest: async (job) => ({
      url: job.destination.url ?? endpoint,
      method: job.destination.method ?? 'PUT',
      headers: {
        Authorization: 'Bearer demo-ephemeral-token',
        'X-Job-Id': job.id,
      },
    }),
    verifyResponse: async ({ httpStatus, headers }) => {
      if (httpStatus < 200 || httpStatus >= 300) {
        throw new MediaPipelineError({
          code: 'HTTP_ERROR',
          message: `Unexpected HTTP ${httpStatus}`,
          httpStatus,
          retryable: httpStatus >= 500 || httpStatus === 429,
        });
      }
      if (!headers.etag) {
        throw new MediaPipelineError({
          code: 'HTTP_ERROR',
          message: 'Server response missing ETag header',
          httpStatus,
          retryable: false,
        });
      }
    },
  });
}

export function App() {
  const pipelineRef = useRef<MediaPipeline | null>(null);
  const [jobs, setJobs] = useState<MediaJob[]>([]);
  const [progressByJob, setProgressByJob] = useState<Record<string, JobProgressState>>({});
  const [capabilities, setCapabilities] = useState<PlatformCapabilities | null>(null);
  const [lastReport, setLastReport] = useState<ReconciliationReport | null>(null);
  const [diagnostics, setDiagnostics] = useState<DiagnosticEntry[]>([]);

  const appendDiagnostic = useCallback((event: string, detail: string) => {
    setDiagnostics((prev) => [{ timestamp: Date.now(), event, detail }, ...prev.slice(0, 29)]);
  }, []);

  const refreshJobs = useCallback(async () => {
    const pipeline = pipelineRef.current;
    if (!pipeline) {
      return;
    }
    const list = await pipeline.listJobs();
    setJobs(list);
  }, []);

  useEffect(() => {
    const pipeline = createBareExamplePipeline();
    pipelineRef.current = pipeline;

    const unsubscribers = [
      pipeline.on('enqueued', ({ job }) => {
        appendDiagnostic('enqueued', `${job.id} (${job.source.fileName})`);
        void refreshJobs();
      }),
      pipeline.on('status_changed', ({ jobId, from, to }) => {
        appendDiagnostic('status_changed', `${jobId}: ${from} -> ${to}`);
        void refreshJobs();
      }),
      pipeline.on('progress', ({ jobId, bytesSent, totalBytes, fraction }) => {
        setProgressByJob((prev) => ({
          ...prev,
          [jobId]: { bytesSent, totalBytes, fraction },
        }));
      }),
      pipeline.on('completed', ({ job, httpStatus }) => {
        appendDiagnostic('completed', `${job.id} HTTP ${httpStatus ?? 200}`);
        void refreshJobs();
      }),
      pipeline.on('failed', ({ job, error }) => {
        appendDiagnostic(
          'failed',
          `${job.id} [${error.code}] ${redactErrorMessage(error.message)}`,
        );
        void refreshJobs();
      }),
      pipeline.on('cancelled', ({ job }) => {
        appendDiagnostic('cancelled', job.id);
        void refreshJobs();
      }),
      pipeline.on('reconciled', ({ report }) => {
        setLastReport(report);
        appendDiagnostic(
          'reconciled',
          `completed=${report.reconciledCompleted} failed=${report.reconciledFailed} stale=${report.recoveredStale}`,
        );
        void refreshJobs();
      }),
    ];

    void (async () => {
      const report = await pipeline.initialize();
      setLastReport(report);
      const caps = await pipeline.getCapabilities();
      setCapabilities(caps);
      await refreshJobs();
    })();

    return () => {
      for (const unsubscribe of unsubscribers) {
        unsubscribe();
      }
      void pipeline.dispose();
    };
  }, [appendDiagnostic, refreshJobs]);

  const enqueueFiles = useCallback(async (count: number) => {
    const pipeline = pipelineRef.current;
    if (!pipeline) {
      return;
    }
    const batchId = Date.now();
    for (let i = 0; i < count; i += 1) {
      await pipeline.enqueue({
        source: {
          uri: `file:///var/mobile/Containers/Data/sample-${batchId}-${i + 1}.jpg`,
          fileName: `sample-${i + 1}.jpg`,
          mimeType: 'image/jpeg',
        },
        destination: {
          url: `${DEFAULT_UPLOAD_ENDPOINT}?token=redacted-query-demo`,
          method: 'PUT',
          uploadType: 'binary',
        },
        metadata: { batchId, index: i },
      });
    }
  }, []);

  const handleCancel = useCallback(async (jobId: string) => {
    await pipelineRef.current?.cancel(jobId);
  }, []);

  const handleRetry = useCallback(async (jobId: string) => {
    await pipelineRef.current?.retry(jobId);
  }, []);

  const handleReconcile = useCallback(async () => {
    const report = await pipelineRef.current?.reconcile();
    if (report) {
      setLastReport(report);
    }
  }, []);

  const redactedSampleUrl = redactUrl(`${DEFAULT_UPLOAD_ENDPOINT}?X-Amz-Signature=secret123`);
  const redactedSampleHeaders = redactHeaders({
    Authorization: 'Bearer demo-ephemeral-token',
    'Content-Type': 'image/jpeg',
  });

  return (
    <SafeAreaView style={styles.container}>
      <ScrollView contentContainerStyle={styles.content}>
        <Text style={styles.title}>react-native-media-pipeline (Bare RN &ge; 0.76)</Text>

        <View style={styles.actions}>
          <Pressable style={styles.button} onPress={() => void enqueueFiles(1)}>
            <Text style={styles.buttonText}>Enqueue 1</Text>
          </Pressable>
          <Pressable style={styles.button} onPress={() => void enqueueFiles(3)}>
            <Text style={styles.buttonText}>Enqueue 3</Text>
          </Pressable>
          <Pressable style={styles.button} onPress={() => void handleReconcile()}>
            <Text style={styles.buttonText}>Reconcile</Text>
          </Pressable>
        </View>

        <Text style={styles.sectionTitle}>Platform Capabilities</Text>
        <Text style={styles.mono}>
          {capabilities ? JSON.stringify(capabilities) : 'Initializing...'}
        </Text>

        <Text style={styles.sectionTitle}>Last Reconciliation</Text>
        <Text style={styles.mono}>{lastReport ? JSON.stringify(lastReport) : 'None yet'}</Text>

        <Text style={styles.sectionTitle}>Jobs ({jobs.length})</Text>
        {jobs.map((job) => {
          const progress = progressByJob[job.id];
          const pct = progress ? Math.round(progress.fraction * 100) : 0;
          return (
            <View key={job.id} style={styles.card}>
              <Text style={styles.cardTitle}>
                {job.source.fileName} — {job.status} ({pct}%)
              </Text>
              <Text style={styles.mono}>
                id={job.id} attempts={job.attemptCount}
                {job.lastErrorCode ? ` error=${job.lastErrorCode}` : ''}
              </Text>
              <View style={styles.row}>
                <Pressable style={styles.smallButton} onPress={() => void handleCancel(job.id)}>
                  <Text style={styles.buttonText}>Cancel</Text>
                </Pressable>
                <Pressable style={styles.smallButton} onPress={() => void handleRetry(job.id)}>
                  <Text style={styles.buttonText}>Retry</Text>
                </Pressable>
              </View>
            </View>
          );
        })}

        <Text style={styles.sectionTitle}>Redacted Diagnostics</Text>
        <Text style={styles.mono}>url={redactedSampleUrl}</Text>
        <Text style={styles.mono}>headers={JSON.stringify(redactedSampleHeaders)}</Text>
        {diagnostics.map((entry) => (
          <Text key={`${entry.timestamp}-${entry.event}-${entry.detail}`} style={styles.mono}>
            [{entry.event}] {entry.detail}
          </Text>
        ))}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#0f172a' },
  content: { padding: 16, gap: 12 },
  title: { fontSize: 18, fontWeight: '700', color: '#f8fafc' },
  sectionTitle: { fontSize: 14, fontWeight: '600', color: '#94a3b8', marginTop: 8 },
  actions: { flexDirection: 'row', gap: 8, flexWrap: 'wrap' },
  row: { flexDirection: 'row', gap: 8, marginTop: 6 },
  button: {
    backgroundColor: '#2563eb',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 6,
  },
  smallButton: {
    backgroundColor: '#334155',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 4,
  },
  buttonText: { color: '#ffffff', fontWeight: '600', fontSize: 12 },
  card: { backgroundColor: '#1e293b', padding: 10, borderRadius: 6, gap: 4 },
  cardTitle: { color: '#f8fafc', fontWeight: '600', fontSize: 13 },
  mono: { color: '#cbd5e1', fontSize: 11, fontFamily: 'monospace' },
});

export default App;
