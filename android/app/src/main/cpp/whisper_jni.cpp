#include <jni.h>
#include <android/log.h>
#include <string>
#include <sstream>
#include <vector>
#include "whisper.h"

#define LOG_TAG "IsoSubWhisper"
#define LOGI(...) __android_log_print(ANDROID_LOG_INFO, LOG_TAG, __VA_ARGS__)
#define LOGE(...) __android_log_print(ANDROID_LOG_ERROR, LOG_TAG, __VA_ARGS__)

static std::string escapeJson(const std::string &input) {
    std::ostringstream oss;
    for (unsigned char c : input) {
        switch (c) {
            case '"':  oss << "\\\""; break;
            case '\\': oss << "\\\\"; break;
            case '\b': oss << "\\b"; break;
            case '\f': oss << "\\f"; break;
            case '\n': oss << "\\n"; break;
            case '\r': oss << "\\r"; break;
            case '\t': oss << "\\t"; break;
            default:
                if (c < 0x20) {
                    char buf[8];
                    snprintf(buf, sizeof(buf), "\\u%04x", c);
                    oss << buf;
                } else {
                    oss << static_cast<char>(c);
                }
        }
    }
    return oss.str();
}

static enum whisper_alignment_heads_preset mapDtwPreset(const std::string &preset) {
    if (preset == "large.v3.turbo") return WHISPER_AHEADS_LARGE_V3_TURBO;
    if (preset == "small") return WHISPER_AHEADS_SMALL;
    if (preset == "base") return WHISPER_AHEADS_BASE;
    return WHISPER_AHEADS_LARGE_V3_TURBO;
}

extern "C" JNIEXPORT jstring JNICALL
Java_com_isosub_android_WhisperEngine_nativeTranscribe(
        JNIEnv *env,
        jobject /* thiz */,
        jstring jModelPath,
        jfloatArray jSamples,
        jstring jLanguage,
        jstring jDtwPreset,
        jint nThreads) {

    const char *modelPathC = env->GetStringUTFChars(jModelPath, nullptr);
    const char *langC = env->GetStringUTFChars(jLanguage, nullptr);
    const char *dtwC = env->GetStringUTFChars(jDtwPreset, nullptr);

    std::string modelPath(modelPathC ? modelPathC : "");
    std::string language(langC ? langC : "pt");
    std::string dtwPreset(dtwC ? dtwC : "large.v3.turbo");

    env->ReleaseStringUTFChars(jModelPath, modelPathC);
    env->ReleaseStringUTFChars(jLanguage, langC);
    env->ReleaseStringUTFChars(jDtwPreset, dtwC);

    jsize numSamples = env->GetArrayLength(jSamples);
    if (numSamples <= 0) {
        return env->NewStringUTF("{\"error\":\"Audio vazio\"}");
    }

    std::vector<float> pcm(numSamples);
    env->GetFloatArrayRegion(jSamples, 0, numSamples, pcm.data());

    struct whisper_context_params cparams = whisper_context_default_params();
    cparams.use_gpu = false;
    cparams.flash_attn = false; // Required so DTW cross-attention alignment runs accurately
    cparams.dtw_token_timestamps = true;
    cparams.dtw_aheads_preset = mapDtwPreset(dtwPreset);

    LOGI("Loading Whisper model: %s (DTW preset: %s, samples: %d)", modelPath.c_str(), dtwPreset.c_str(), (int)numSamples);
    struct whisper_context *ctx = whisper_init_from_file_with_params(modelPath.c_str(), cparams);
    if (!ctx) {
        LOGE("Failed to load whisper model at %s", modelPath.c_str());
        return env->NewStringUTF("{\"error\":\"Falha ao carregar modelo Whisper.\"}");
    }

    struct whisper_full_params wparams = whisper_full_default_params(WHISPER_SAMPLING_GREEDY);
    wparams.n_threads = nThreads > 0 ? nThreads : 4;
    wparams.language = language.c_str();
    wparams.translate = false;
    wparams.token_timestamps = true;
    wparams.print_progress = false;
    wparams.print_realtime = false;
    wparams.print_special = false;
    wparams.print_timestamps = false;

    int rc = whisper_full(ctx, wparams, pcm.data(), numSamples);
    if (rc != 0) {
        whisper_free(ctx);
        LOGE("whisper_full returned error code %d", rc);
        return env->NewStringUTF("{\"error\":\"Falha na transcricao whisper.cpp.\"}");
    }

    std::ostringstream json;
    json << "{\"tokens\":[";
    bool first = true;

    const int nSegments = whisper_full_n_segments(ctx);
    for (int i = 0; i < nSegments; ++i) {
        const int nTokens = whisper_full_n_tokens(ctx, i);
        for (int j = 0; j < nTokens; ++j) {
            const whisper_token_data tok = whisper_full_get_token_data(ctx, i, j);
            const char *txt = whisper_full_get_token_text(ctx, i, j);
            if (!txt) continue;

            if (!first) json << ",";
            first = false;

            // t0 and t1 are in centiseconds; convert to milliseconds (* 10). t_dtw stays in centiseconds (-1 if unavailable).
            json << "{\"text\":\"" << escapeJson(std::string(txt))
                 << "\",\"from\":" << (tok.t0 * 10)
                 << ",\"to\":" << (tok.t1 * 10)
                 << ",\"dtw\":" << tok.t_dtw
                 << "}";
        }
    }
    json << "]}";

    whisper_free(ctx);
    return env->NewStringUTF(json.str().c_str());
}
