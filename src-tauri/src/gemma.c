/* Runs the small Gemma 3 model for gemma.rs, with ggml. One question at a time.
   Like llama.cpp's src/models/gemma3.cpp (MIT). */
#include "ggml-alloc.h"
#include "ggml-backend.h"
#include "ggml-cpu.h"
#include "gguf.h"
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#define WIN32_LEAN_AND_MEAN
#include <windows.h>

enum { LAYERS = 18, WIDTH = 640, HEADS = 4, HEAD = 256, INNER = 2048, ROOM = 320, NODES = 2048 };

struct layer {
    struct ggml_tensor *attn_norm, *q, *k, *v, *q_norm, *k_norm, *out, *attn_post, *ffn_norm, *gate, *up, *down, *ffn_post;
    struct ggml_tensor *past_k, *past_v;
};

struct gemma {
    struct gguf_context *file;
    struct ggml_context *weights, *past;
    const char *data;
    struct ggml_tensor *words, *norm;
    struct layer layers[LAYERS];
    ggml_backend_t cpu;
    ggml_gallocr_t memory;
    int64_t names, scores;
};

static void quiet(enum ggml_log_level level, const char *text, void *user) {
    (void)level;
    (void)text;
    (void)user;
}

/* The file is only looked at where it is needed, and Windows can drop it from memory at any time. */
static const char *map(const char *path, size_t *size) {
    wchar_t wide[1024];
    if (!MultiByteToWideChar(CP_UTF8, 0, path, -1, wide, 1024)) return NULL;
    HANDLE file = CreateFileW(wide, GENERIC_READ, FILE_SHARE_READ, NULL, OPEN_EXISTING, 0, NULL);
    if (file == INVALID_HANDLE_VALUE) return NULL;
    const char *data = NULL;
    LARGE_INTEGER length;
    HANDLE mapping = CreateFileMappingW(file, NULL, PAGE_READONLY, 0, 0, NULL);
    if (mapping && GetFileSizeEx(file, &length)) {
        *size = (size_t)length.QuadPart;
        data = MapViewOfFile(mapping, FILE_MAP_READ, 0, 0, 0);
    }
    if (mapping) CloseHandle(mapping);
    CloseHandle(file);
    return data;
}

void gemma_free(struct gemma *g) {
    if (!g) return;
    if (g->memory) ggml_gallocr_free(g->memory);
    if (g->cpu) ggml_backend_free(g->cpu);
    if (g->past) ggml_free(g->past);
    if (g->weights) ggml_free(g->weights);
    if (g->file) gguf_free(g->file);
    if (g->data) UnmapViewOfFile(g->data);
    free(g);
}

static struct ggml_tensor *weight(struct gemma *g, int layer, const char *name, int64_t wide, int64_t high) {
    char full[64];
    if (layer < 0) snprintf(full, sizeof full, "%s.weight", name);
    else snprintf(full, sizeof full, "blk.%d.%s.weight", layer, name);
    struct ggml_tensor *found = ggml_get_tensor(g->weights, full);
    return found && found->ne[0] == wide && found->ne[1] == high ? found : NULL;
}

struct gemma *gemma_load(const char *path) {
    ggml_log_set(quiet, NULL);
    struct gemma *g = calloc(1, sizeof *g);
    if (!g) return NULL;
    size_t size = 0;
    struct gguf_init_params params = {.no_alloc = true, .ctx = &g->weights};
    g->file = gguf_init_from_file(path, params);
    if (!g->file || !(g->data = map(path, &size))) goto failed;
    for (int64_t i = 0; i < gguf_get_n_tensors(g->file); i++) {
        size_t at = gguf_get_data_offset(g->file) + gguf_get_tensor_offset(g->file, i);
        if (at + gguf_get_tensor_size(g->file, i) > size) goto failed;
        ggml_get_tensor(g->weights, gguf_get_tensor_name(g->file, i))->data = (void *)(g->data + at);
    }
    g->names = gguf_find_key(g->file, "tokenizer.ggml.tokens");
    g->scores = gguf_find_key(g->file, "tokenizer.ggml.scores");
    if (g->names < 0 || g->scores < 0) goto failed;
    int64_t count = (int64_t)gguf_get_arr_n(g->file, g->names);
    g->words = weight(g, -1, "token_embd", WIDTH, count);
    g->norm = weight(g, -1, "output_norm", WIDTH, 1);
    if (!g->words || !g->norm || (int64_t)gguf_get_arr_n(g->file, g->scores) != count) goto failed;

    struct ggml_init_params room = {.mem_size = LAYERS * 2 * (ROOM * HEAD * sizeof(float) + ggml_tensor_overhead() + 64)};
    if (!(g->past = ggml_init(room))) goto failed;
    for (int i = 0; i < LAYERS; i++) {
        struct layer *l = &g->layers[i];
        if (!(l->attn_norm = weight(g, i, "attn_norm", WIDTH, 1)) || !(l->q = weight(g, i, "attn_q", WIDTH, HEADS * HEAD)) ||
            !(l->k = weight(g, i, "attn_k", WIDTH, HEAD)) || !(l->v = weight(g, i, "attn_v", WIDTH, HEAD)) ||
            !(l->q_norm = weight(g, i, "attn_q_norm", HEAD, 1)) || !(l->k_norm = weight(g, i, "attn_k_norm", HEAD, 1)) ||
            !(l->out = weight(g, i, "attn_output", HEADS * HEAD, WIDTH)) ||
            !(l->attn_post = weight(g, i, "post_attention_norm", WIDTH, 1)) || !(l->ffn_norm = weight(g, i, "ffn_norm", WIDTH, 1)) ||
            !(l->gate = weight(g, i, "ffn_gate", WIDTH, INNER)) || !(l->up = weight(g, i, "ffn_up", WIDTH, INNER)) ||
            !(l->down = weight(g, i, "ffn_down", INNER, WIDTH)) || !(l->ffn_post = weight(g, i, "post_ffw_norm", WIDTH, 1)))
            goto failed;
        l->past_k = ggml_new_tensor_2d(g->past, GGML_TYPE_F32, HEAD, ROOM);
        l->past_v = ggml_new_tensor_2d(g->past, GGML_TYPE_F32, HEAD, ROOM);
    }
    g->cpu = ggml_backend_cpu_init();
    g->memory = ggml_gallocr_new(ggml_backend_cpu_buffer_type());
    if (g->cpu && g->memory) return g;
failed:
    gemma_free(g);
    return NULL;
}

int gemma_words(const struct gemma *g) { return (int)gguf_get_arr_n(g->file, g->names); }
const char *gemma_word(const struct gemma *g, int i) { return gguf_get_arr_str(g->file, g->names, i); }
const float *gemma_scores(const struct gemma *g) { return gguf_get_arr_data(g->file, g->scores); }

static struct ggml_tensor *norm(struct ggml_context *c, struct ggml_tensor *x, struct ggml_tensor *weight) {
    return ggml_mul(c, ggml_rms_norm(c, x, 1e-6f), weight);
}

static struct ggml_tensor *keep(struct ggml_context *c, struct ggml_cgraph *graph, struct ggml_tensor *new_ones,
                                struct ggml_tensor *all, int past, int total) {
    struct ggml_tensor *place = ggml_view_2d(c, all, HEAD, total - past, all->nb[1], past * all->nb[1]);
    ggml_build_forward_expand(graph, ggml_cpy(c, new_ones, place));
    return ggml_view_2d(c, all, HEAD, total, all->nb[1], 0);
}

/* Reads `count` more tokens after the `past` ones. Returns which of the `choices` comes next, or -1. */
int gemma_next(struct gemma *g, const int *tokens, int count, int past, const int *choices, int choice_count, int threads) {
    int total = past + count;
    if (count < 1 || past < 0 || total > ROOM || choice_count < 1) return -1;
    struct ggml_init_params params = {
        .mem_size = NODES * ggml_tensor_overhead() + ggml_graph_overhead_custom(NODES, false), .no_alloc = true};
    struct ggml_context *c = ggml_init(params);
    if (!c) return -1;
    struct ggml_cgraph *graph = ggml_new_graph_custom(c, NODES, false);
    struct ggml_tensor *asked = ggml_new_tensor_1d(c, GGML_TYPE_I32, count);
    struct ggml_tensor *places = ggml_new_tensor_1d(c, GGML_TYPE_I32, count);
    struct ggml_tensor *last = ggml_new_tensor_1d(c, GGML_TYPE_I32, 1);
    struct ggml_tensor *offered = ggml_new_tensor_1d(c, GGML_TYPE_I32, choice_count);
    struct ggml_tensor *mask = ggml_new_tensor_2d(c, GGML_TYPE_F32, total, count);
    struct ggml_tensor *inputs[] = {asked, places, last, offered, mask};
    for (int i = 0; i < 5; i++) ggml_set_input(inputs[i]);

    struct ggml_tensor *x = ggml_scale(c, ggml_get_rows(c, g->words, asked), sqrtf(WIDTH));
    for (int i = 0; i < LAYERS; i++) {
        struct layer *l = &g->layers[i];
        /* Every sixth layer looks far, the others near. Near is 512 tokens, more than there ever are here. */
        float base = i % 6 == 5 ? 1000000.0f : 10000.0f;
        struct ggml_tensor *y = norm(c, x, l->attn_norm);
        struct ggml_tensor *q = ggml_reshape_3d(c, ggml_mul_mat(c, l->q, y), HEAD, HEADS, count);
        struct ggml_tensor *k = ggml_reshape_3d(c, ggml_mul_mat(c, l->k, y), HEAD, 1, count);
        struct ggml_tensor *v = ggml_mul_mat(c, l->v, y);
        q = ggml_rope_ext(c, norm(c, q, l->q_norm), places, NULL, HEAD, GGML_ROPE_TYPE_NEOX, 0, base, 1, 0, 1, 32, 1);
        k = ggml_rope_ext(c, norm(c, k, l->k_norm), places, NULL, HEAD, GGML_ROPE_TYPE_NEOX, 0, base, 1, 0, 1, 32, 1);
        k = keep(c, graph, ggml_reshape_2d(c, k, HEAD, count), l->past_k, past, total);
        v = keep(c, graph, v, l->past_v, past, total);

        struct ggml_tensor *look = ggml_mul_mat(c, k, ggml_permute(c, q, 0, 2, 1, 3));
        look = ggml_soft_max_ext(c, look, mask, 1.0f / sqrtf(HEAD), 0);
        y = ggml_mul_mat(c, ggml_cont(c, ggml_transpose(c, v)), look);
        y = ggml_cont_2d(c, ggml_permute(c, y, 0, 2, 1, 3), HEADS * HEAD, count);
        y = ggml_mul_mat(c, l->out, y);
        if (i == LAYERS - 1) {
            y = ggml_get_rows(c, y, last);
            x = ggml_get_rows(c, x, last);
        }
        x = ggml_add(c, norm(c, y, l->attn_post), x);
        y = norm(c, x, l->ffn_norm);
        y = ggml_mul(c, ggml_gelu(c, ggml_mul_mat(c, l->gate, y)), ggml_mul_mat(c, l->up, y));
        x = ggml_add(c, norm(c, ggml_mul_mat(c, l->down, y), l->ffn_post), x);
    }
    /* Only words that can come next get a score. For all 262144 it takes longer than everything before. */
    struct ggml_tensor *scores = ggml_mul_mat(c, ggml_get_rows(c, g->words, offered), norm(c, x, g->norm));
    ggml_set_output(scores);
    ggml_build_forward_expand(graph, scores);

    int best = -1;
    if (ggml_gallocr_alloc_graph(g->memory, graph)) {
        memcpy(asked->data, tokens, count * sizeof(int));
        memcpy(offered->data, choices, choice_count * sizeof(int));
        *(int *)last->data = count - 1;
        for (int i = 0; i < count; i++) {
            ((int *)places->data)[i] = past + i;
            for (int j = 0; j < total; j++) ((float *)mask->data)[i * total + j] = j > past + i ? -INFINITY : 0.0f;
        }
        ggml_backend_cpu_set_n_threads(g->cpu, threads);
        if (ggml_backend_graph_compute(g->cpu, graph) == GGML_STATUS_SUCCESS) {
            const float *score = scores->data;
            best = 0;
            for (int i = 1; i < choice_count; i++)
                if (score[i] > score[best]) best = i;
        }
    }
    ggml_free(c);
    return best;
}
