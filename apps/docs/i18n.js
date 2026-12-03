window.RNMP_I18N = {
  vi: {
    pageTitle: 'react-native-media-pipeline — Pipeline tải media chuẩn New Architecture',
    nav: {
      architecture: 'Kiến trúc',
      capabilities: 'Tính năng',
      compare: 'So sánh',
      docs: 'Tài liệu',
      packages: 'Các gói',
    },
    hero: {
      pill: 'v0.5.0-beta.0 đã lên npm · Xác thực Provenance',
      titleHtml:
        'Một pipeline. Mọi media.<br /><span class="hero-title-accent">Thực thi tin cậy.</span>',
      subtitle:
        'Bộ công cụ TypeScript-first chuẩn New Architecture (TurboModule) cho React Native để chuẩn bị, xếp hàng, lưu bền vững, tải lên và phục hồi tác vụ media qua mạng di động chập chờn, chạy nền OS và khởi động lại app.',
      installBadge: '0 peer dep SQLite',
      ctaDocs: 'Đọc tài liệu',
      ctaArch: 'Khám phá State Machine',
      copy: 'Sao chép',
      copied: 'Đã chép',
      simBtnNetwork: 'Mất mạng',
      simBtnKill: 'OS Kill & Mở lại',
      simBtnComplete: 'Hoàn tất',
      simInitialMeta: '3.8 MB → 612 KB (ImageIO · Đã xóa GPS EXIF)',
      simInitialSub: 'iOS URLSession chạy nền #bg-841 · 68%',
      simInitialLogs: [
        ['info', '[prepare]', 'Thu nhỏ 4032×3024 → 1600×1200, xóa metadata GPS EXIF'],
        ['info', '[auth]', 'resolveRequest() lấy presigned PUT URL mới (không lưu SQLite)'],
        ['ok', '[native]', 'Bàn giao file đã stage cho daemon chạy nền của OS'],
      ],
    },
    simScenarios: {
      network: {
        substatus: 'Phát hiện mất mạng · Lên lịch retry full-jitter sau 2.4s',
        logs: [
          ['warn', '[net]', 'Mất kết nối (NSURLErrorNetworkConnectionLost)'],
          ['info', '[core]', 'Phân loại lỗi có thể retry -> chuyển sang retry_wait'],
          ['ok', '[auth]', 'Lần thử tiếp theo sẽ gọi lại resolveRequest() lấy token mới'],
        ],
      },
      kill: {
        substatus: 'App mở lại · Reconciler Case A khớp bản ghi SQLite',
        logs: [
          ['warn', '[os]', 'JS runtime bị OS đóng khi app đang chạy nền'],
          ['ok', '[native]', 'URLSessionTaskDelegate ghi trạng thái completed vào SQLite WAL'],
          ['info', '[boot]', 'pipeline.initialize() chạy Case A -> gọi verifyResponse()'],
        ],
      },
      complete: {
        substatus: 'Xác thực HTTP 200 · Đã dọn file tạm workingUri',
        logs: [
          ['ok', '[verify]', 'verifyS3Response() xác nhận ETag & HTTP 200'],
          ['info', '[stage]', 'Đã xóa file tạm workingUri khỏi bộ nhớ cache app'],
          ['ok', '[done]', 'Job chuyển sang completed · 0 lần upload trùng lặp'],
        ],
      },
    },
    metrics: {
      testsVal: '121 Tests',
      testsLabel: '76 TS · 17 Swift XCTest · 28 Kotlin (API 24 & 34)',
      rnVal: 'RN ≥ 0.76',
      rnLabel: 'New Architecture TurboModule & Expo SDK ≥ 52',
      sqliteVal: '0 SQLite Deps',
      sqliteLabel: 'Tích hợp sẵn OS SQLite WAL — không xung đột peer-dep',
      secretsVal: '0 Secret Lưu Đĩa',
      secretsLabel: 'resolveRequest() động + tự động ẩn thông tin nhạy cảm',
    },
    arch: {
      eyebrow: 'Lõi Xác Định (Deterministic Core)',
      title: 'Máy trạng thái 10 bước & Khớp dữ liệu khi khởi động',
      descHtml:
        '<code>@rn-media-pipeline/core</code> quản lý máy trạng thái 10 bước bằng TypeScript thuần, trong khi Swift và Kotlin native ghi kết quả transfer trực tiếp vào OS SQLite — kể cả khi JavaScript bị tạm dừng hoặc OS đóng app.',
      smTitle: 'Vòng đời Job 10 trạng thái (tương tác)',
      smHint: 'Bấm vào từng trạng thái để xem bất biến kỹ thuật',
      allowedLabel: 'Chuyển trạng thái hợp lệ',
      sqliteLabel: 'Lưu trữ SQLite',
      recTitle: 'Khớp trạng thái khi khởi động (Cases A–E)',
      recHint: 'Tự động chạy khi gọi await pipeline.initialize()',
      caseTabs: {
        A: 'Case A · Xong khi tắt app',
        B: 'Case B · Lỗi khi tắt app',
        C: 'Case C · Đang chạy nền',
        D: 'Case D · Force-Quit / Treo',
        E: 'Case E · Tác vụ OS mồ côi',
      },
      caseLabels: {
        step1: '1. Trạng thái SQLite vs OS',
        step2: '2. Hành động của Reconciler',
        step3: '3. Kết quả xác định',
      },
    },
    stateInfo: {
      queued: {
        desc: 'Job đã được lưu bền vững vào OS SQLite WAL và chờ slot chuẩn bị (giới hạn bởi prepareConcurrency, mặc định 2).',
        next: 'preparing, paused, cancelled',
        sqlite: 'media_jobs (status = "queued")',
      },
      preparing: {
        desc: 'File nguồn (file:// hoặc Android content://) được copy vào vùng lưu trữ riêng của app và đi qua các processor (vd: ImageIO / BitmapFactory thu nhỏ + xóa GPS EXIF).',
        next: 'ready, retry_wait, paused, failed, cancelled',
        sqlite: 'media_jobs (ghi nhận workingUri khi thành công)',
      },
      ready: {
        desc: 'File workingUri đã sẵn sàng trên đĩa và chờ slot upload (giới hạn bởi concurrency, mặc định 3).',
        next: 'uploading, paused, cancelled',
        sqlite: 'media_jobs (status = "ready")',
      },
      uploading: {
        desc: 'File đã stage được bàn giao cho engine mạng native của OS (iOS URLSession hoặc Android HttpURLConnection / WorkManager). Header xác thực hoặc presigned URL được lấy mới ngay trước khi gửi và không bao giờ ghi xuống SQLite.',
        next: 'verifying, completed, retry_wait, paused, failed, cancelled',
        sqlite: 'media_jobs + media_transfers (WAL)',
      },
      verifying: {
        desc: 'Transfer native đã hoàn tất với metadata phản hồi HTTP. Lõi chạy hàm verifyResponse() tùy chọn (vd: verifyS3Response) trước khi đánh dấu hoàn thành.',
        next: 'completed, retry_wait, failed',
        sqlite: 'media_transfers (header & status đã lọc an toàn)',
      },
      completed: {
        desc: 'Trạng thái thành công cuối cùng. File tạm workingUri được tự động dọn sạch trong khi bản ghi vẫn truy vấn được cho đến khi dọn theo chính sách lưu giữ.',
        next: 'Trạng thái cuối (không chuyển tiếp)',
        sqlite: 'media_jobs (mốc thời gian completedAt)',
      },
      retry_wait: {
        desc: 'Gặp lỗi mạng hoặc 5xx/429 có thể thử lại. Lõi lên lịch exponential backoff full-jitter (tôn trọng HTTP Retry-After). Nếu OS đã dọn mất workingUri, hệ thống tự prepare lại.',
        next: 'preparing, ready, paused, cancelled',
        sqlite: 'media_jobs (nextRetryAt, attemptCount)',
      },
      paused: {
        desc: 'Người dùng hoặc app tạm dừng job. Mọi transfer native đang chạy được hủy gọn; khi tiếp tục sẽ đưa lại vào hàng đợi mà không mất metadata.',
        next: 'queued, ready, cancelled',
        sqlite: 'media_jobs (status = "paused")',
      },
      failed: {
        desc: 'Trạng thái lỗi cuối sau khi gặp lỗi không thể retry (vd: 4xx) hoặc hết lượt thử. Thông báo lỗi tự động được lọc bỏ thông tin nhạy cảm.',
        next: 'queued (khi gọi chủ động pipeline.retry(jobId))',
        sqlite: 'media_jobs (lastError đã redact)',
      },
      cancelled: {
        desc: 'Trạng thái hủy bởi người dùng. Hủy tác vụ OS đang chạy, xóa file handoff 0600 trên Android và dọn file tạm workingUri.',
        next: 'Trạng thái cuối (không chuyển tiếp)',
        sqlite: 'media_jobs (status = "cancelled")',
      },
    },
    reconcileCases: {
      A: {
        persisted:
          'Bản ghi job vẫn là <code>uploading</code>, nhưng native delegate đã ghi <code>completed</code> vào <code>media_transfers</code> khi JS bị đóng.',
        action:
          'Chạy <code>verifyResponse()</code> (nếu có cấu hình) bằng header/metadata an toàn đã lưu, sau đó dọn file tạm <code>workingUri</code>.',
        outcome:
          'Job chuyển mượt sang <code>completed</code> và phát sự kiện hoàn tất — không bao giờ upload trùng.',
      },
      B: {
        persisted:
          'Bản ghi job là <code>uploading</code> và native transfer đã ghi nhận <code>failed</code> vào SQLite khi JS runtime đang tạm dừng.',
        action:
          'Phân loại lỗi theo chính sách retry (kiểm tra số lần thử, HTTP status và <code>Retry-After</code>).',
        outcome:
          'Đưa vào <code>retry_wait</code> với full-jitter backoff hoặc chuyển sang trạng thái cuối <code>failed</code>.',
      },
      C: {
        persisted:
          'Bản ghi job là <code>uploading</code> và tác vụ OS tương ứng vẫn đang chạy thực tế trong <code>URLSession</code> hoặc <code>WorkManager</code>.',
        action: 'Gắn lại các listener tiến độ và hoàn tất từ JS vào native transfer ID đang chạy.',
        outcome:
          'Quá trình upload tiếp tục liền mạch với tiến độ thời gian thực — không gián đoạn, không trùng lặp.',
      },
      D: {
        persisted:
          'Job đang ở <code>uploading</code> hoặc <code>preparing</code>, nhưng không có tác vụ OS nào đang chạy và chưa có bản ghi kết thúc (vd: người dùng vuốt tắt app hoặc crash).',
        action:
          'Ghi nhận <code>NATIVE_TASK_NOT_FOUND</code> và áp dụng chính sách retry; tự chuẩn bị lại nếu mất <code>workingUri</code>.',
        outcome:
          'Chuyển sang <code>retry_wait</code> (hoặc <code>failed</code> nếu hết lượt) — không bao giờ bị treo vĩnh viễn.',
      },
      E: {
        persisted:
          'Có tác vụ OS chạy nền thuộc <code>pipelineId</code> này nhưng không có bản ghi job tương ứng trong SQLite.',
        action: 'Hủy tác vụ native mồ côi trong đúng phạm vi <code>pipelineId</code> này.',
        outcome:
          'Giải phóng băng thông và pin mà không đụng tới bất kỳ <code>pipelineId</code> nào khác.',
      },
    },
    cap: {
      eyebrow: 'Sẵn sàng cho Production',
      title: 'Đầy đủ mọi mảnh ghép một pipeline upload di động cần',
      desc: 'Thiết kế dạng module gọn nhẹ. Chỉ cài TurboModule lõi, hoặc lắp thêm xử lý ảnh native, S3 multipart và DevTools lọc secret.',
      cards: [
        {
          title: 'Tích hợp sẵn OS SQLite (WAL)',
          descHtml:
            'Dùng trực tiếp C <code>sqlite3</code> trên iOS và <code>SQLiteOpenHelper</code> trên Android (API 24–35). Không xung đột với <code>expo-sqlite</code>, <code>op-sqlite</code> hay MMKV.',
        },
        {
          title: 'Tải lên chạy nền cấp OS',
          descHtml:
            'Dùng <code>URLSessionConfiguration.background</code> trên iOS và <code>WorkManager</code> + Foreground Service (<code>DATA_SYNC</code>) trên Android — kèm tài liệu minh bạch về giới hạn force-quit của OS.',
        },
        {
          title: 'Xử lý ảnh Native của OS',
          descHtml:
            'Kiểm tra magic-byte, thu nhỏ ảnh an toàn bộ nhớ, nén JPEG/PNG/WebP/HEIC và xóa GPS EXIF bảo vệ quyền riêng tư bằng <code>ImageIO</code> và <code>BitmapFactory</code>.',
        },
        {
          title: 'S3 Presigned & Multipart',
          descHtml:
            'Resolver lắp ngay cho AWS S3, Cloudflare R2 và MinIO (presigned PUT/POST), hỗ trợ điều phối multipart cho file &ge; 5 MiB.',
        },
        {
          title: 'Không bao giờ lưu Secret',
          descHtml:
            'Token và presigned URL được lấy mới qua <code>resolveRequest(job)</code>. Trên Android, file handoff chạy nền có quyền <code>0600</code> và tự xóa ngay khi worker khởi chạy.',
        },
        {
          title: 'Expo Config Plugin & DevTools',
          descHtml:
            'Cấu hình CNG 1 dòng tự nối <code>AppDelegate</code> iOS và quyền Android. Gói <code>@rn-media-pipeline/devtools</code> tùy chọn xuất snapshot chẩn đoán đã lọc secret.',
        },
      ],
    },
    compare: {
      eyebrow: 'Tại sao nên chuyển',
      title: 'So với việc tự lắp ghép hàng đợi upload',
      descHtml:
        'Ngừng chắp vá <code>fetch</code>, <code>AsyncStorage</code> và các fork native cũ kỹ dễ gãy trên React Native New Architecture.',
      colFeature: 'Khả năng',
      colDiy: 'Tự làm (fetch + AsyncStorage + fork)',
      rows: [
        [
          'React Native New Architecture',
          'TurboModule Swift & Kotlin native kèm Codegen spec',
          'Module bridge cũ hoặc các fork đã ngừng bảo trì',
        ],
        [
          'Expo Dev Builds (CNG)',
          'Config Plugin chính chủ, tự nối code native an toàn',
          'Phải tự sửa tay AppDelegate & AndroidManifest',
        ],
        [
          'Lưu trữ bền vững',
          'Tích hợp sẵn OS SQLite WAL (0 peer-dep SQLite thêm)',
          'Giới hạn dung lượng AsyncStorage hoặc xung đột peer-dep SQLite',
        ],
        [
          'Phục hồi sau Crash & Restart',
          'Bộ khớp khởi động Cases A–E xác định hoàn toàn',
          'Upload bị kẹt, thanh tiến độ ảo, gửi trùng lặp',
        ],
        [
          'Upload chạy nền cấp OS',
          'iOS URLSession background + Android WorkManager / FGS',
          'Tạm dừng hoặc lỗi ngay khi JS bị đóng băng',
        ],
        [
          'An toàn Token & Secret',
          'resolveRequest() động — 0 secret ghi vào SQLite',
          'Bearer token hết hạn bị lưu lộ trong hàng đợi JSON',
        ],
      ],
    },
    docs: {
      eyebrow: 'Tài liệu',
      title: 'Công thức tích hợp copy-paste cho production',
      desc: 'Chọn từng tab bên dưới (hoặc dùng phím mũi tên Trái/Phải) để xem hướng dẫn cài đặt, React Hooks, Expo Config Plugin, xử lý ảnh + S3, chạy nền OS và DevTools.',
      tabs: {
        quickstart: 'Bắt đầu nhanh',
        hooks: 'React Hooks',
        expo: 'Cài Expo & Bare',
        imageS3: 'Ảnh + S3 Transport',
        background: 'Chạy nền & Giới hạn OS',
        devtools: 'DevTools & Bảo mật',
      },
      intros: {
        quickstart:
          'Khởi tạo pipeline một lần khi mở app. <code>pipeline.initialize()</code> tự động chạy Startup Reconciliation (Cases A–E) với OS SQLite và các tác vụ native đang chạy trước khi tiếp tục hàng đợi.',
        hooks:
          'Dùng <code>usePipelineQueue</code> và <code>useUploadJob</code> (dựa trên <code>useSyncExternalStore</code> của React 18/19) để gắn trạng thái upload, tiến độ byte và nút retry/cancel vào màn hình React Native chỉ trong vài dòng.',
        expo: 'Với Expo Development Builds (CNG), chỉ cần thêm Config Plugin tích hợp sẵn. Plugin tự động nối xử lý background URLSession ở iOS <code>AppDelegate</code> và khai báo quyền Foreground Service cho Android.',
        imageS3:
          'Kết hợp <code>@rn-media-pipeline/processor-image</code> (<code>ImageIO</code> / <code>BitmapFactory</code>) với <code>@rn-media-pipeline/transport-s3</code> để thu nhỏ ảnh, xóa GPS EXIF và tải thẳng lên S3, Cloudflare R2 hoặc MinIO.',
        background:
          '<code>react-native-media-pipeline</code> dùng daemon chạy nền thật của cả 2 hệ điều hành, đồng thời minh bạch tuyệt đối về giới hạn kỹ thuật của iOS và Android.',
        devtools:
          'Gắn <code>@rn-media-pipeline/devtools</code> khi dev hoặc hỗ trợ khách hàng để lưu ring buffer sự kiện có giới hạn và xuất JSON chẩn đoán đã lọc sạch secret.',
      },
      bgTable: {
        colScenario: 'Tình huống',
        rows: [
          [
            'App ẩn xuống nền / khóa màn hình',
            'Tiếp tục chạy qua daemon <code>nsurlsessiond</code>',
            'Tiếp tục chạy qua WorkManager / Foreground Service',
          ],
          [
            'OS đóng tiến trình JS',
            'Native delegate ghi kết quả vào SQLite; tự khớp khi mở app lại',
            'Worker ghi kết quả vào SQLite; tự khớp khi mở app lại',
          ],
          [
            'Người dùng vuốt tắt / Force Stop',
            '<strong>Không đảm bảo.</strong> iOS hủy session; Case D tự retry khi mở lại app',
            '<strong>Không đảm bảo.</strong> Android dừng WorkManager đến khi người dùng mở lại app',
          ],
        ],
        calloutHtml:
          '<strong>Cam kết minh bạch về OS:</strong> Không thư viện React Native nào có thể vượt qua thao tác vuốt tắt của người dùng trên iOS hay Force Stop trên Android. Thay vì hứa hẹn bất khả thi, <code>react-native-media-pipeline</code> lưu bền vững mọi job trong SQLite WAL và phục hồi gọn qua Case D ở lần mở app kế tiếp.',
      },
    },
    packages: {
      eyebrow: 'Monorepo Dạng Module',
      title: '6 gói tập trung, sẵn sàng cho production',
      desc: 'Mỗi gói đều có khai báo TypeScript đầy đủ, phát hành kèm npm Provenance từ GitHub Actions và tách bạch ranh giới kiến trúc.',
      descs: [
        'TurboModule React Native chính (Swift & Kotlin), lưu trữ OS SQLite WAL, upload chạy nền và Expo Config Plugin.',
        'Lõi TypeScript thuần: máy trạng thái 10 bước, bộ điều phối concurrency, retry full-jitter, lọc secret và bộ khớp Cases A–E.',
        'Xử lý ảnh bằng API native iOS ImageIO & Android BitmapFactory: kiểm tra magic-byte, thu nhỏ, nén và xóa GPS EXIF.',
        'Resolver presigned PUT/POST, kiểm tra phản hồi/SHA-256 tùy biến và điều phối multipart resumable &ge; 5 MiB (qua sessionStore) cho S3, R2 & MinIO.',
        'Điều phối upload nối tiếp chuẩn tus.io 1.0.0 theo từng chunk, tự phục hồi HEAD offset và xử lý 409 cho Supabase, Cloudflare Stream & Mux.',
        'Ring buffer tùy chọn và trình xuất snapshot chẩn đoán đã ẩn secret giúp debug lỗi upload trên production an toàn.',
      ],
    },
    footer: {
      note: 'Giấy phép MIT · Bộ công cụ mã nguồn mở cho React Native New Architecture.',
      roadmap: 'Lộ trình',
      contributing: 'Đóng góp',
      security: 'Bảo mật',
    },
  },
};
