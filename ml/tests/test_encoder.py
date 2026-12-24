"""Checks the training code offline with a tiny random model. It says nothing about accuracy."""

import pytest

torch = pytest.importorskip("torch")
transformers = pytest.importorskip("transformers")

from relay_ml import encoder  # noqa: E402
from relay_ml.date_spans import score, without_seen  # noqa: E402

DATA = [
    ("kal subah alarm lagao".split(), [1, 1, 0, 0]),
    ("alarm lagao friday ko".split(), [0, 0, 1, 1]),
    ("gaana bajao".split(), [0, 0]),
    ("mujhe kal yaad dilana".split(), [0, 1, 0, 0]),
] * 6


@pytest.fixture(scope="module")
def tiny(tmp_path_factory):
    """A 2-layer XLM-RoBERTa and a tokenizer that splits words into pieces."""
    from tokenizers import Tokenizer, models, pre_tokenizers, processors, trainers

    tok = Tokenizer(models.BPE(unk_token="<unk>"))
    tok.pre_tokenizer = pre_tokenizers.Metaspace()
    special = ["<s>", "<pad>", "</s>", "<unk>", "<mask>"]
    tok.train_from_iterator(
        [" ".join(w) for w, _ in DATA],
        trainers.BpeTrainer(vocab_size=45, special_tokens=special),
    )
    tok.post_processor = processors.TemplateProcessing(
        single="<s> $A </s>", special_tokens=[("<s>", 0), ("</s>", 2)]
    )
    folder = tmp_path_factory.mktemp("tiny")
    transformers.PreTrainedTokenizerFast(
        tokenizer_object=tok,
        bos_token="<s>",
        eos_token="</s>",
        unk_token="<unk>",
        pad_token="<pad>",
        mask_token="<mask>",
    ).save_pretrained(folder)
    config = transformers.XLMRobertaConfig(
        vocab_size=tok.get_vocab_size(),
        hidden_size=32,
        num_hidden_layers=2,
        num_attention_heads=2,
        intermediate_size=64,
        max_position_embeddings=140,
        pad_token_id=1,
    )
    torch.manual_seed(0)
    transformers.XLMRobertaForTokenClassification(config).save_pretrained(folder)
    return str(folder)


def test_each_word_is_labelled_once_however_it_is_split(tiny):
    tokenizer = transformers.AutoTokenizer.from_pretrained(tiny)
    batch, labels = encoder.encode(tokenizer, DATA[:4])
    assert batch["input_ids"].shape[1] > 6, "words are split into pieces"
    for row, (_, marks) in enumerate(DATA[:4]):
        assert labels[row][labels[row] != encoder.IGNORE].tolist() == marks


def test_training_learns_and_predicts_one_mark_per_word(tiny):
    model, tokenizer, dev_f1 = encoder.train(tiny, (DATA, DATA[:4]), 1, 25, 5e-3, 8, "cpu")
    marks = encoder.predict(model, tokenizer, DATA[:4])
    assert [len(m) for m in marks] == [len(w) for w, _ in DATA[:4]]
    assert score(DATA[:4], marks)["span_f1"] == dev_f1 == 1.0


def test_a_very_long_sentence_keeps_every_word(tiny):
    transformers.logging.set_verbosity_error()
    model = transformers.AutoModelForTokenClassification.from_pretrained(tiny)
    tokenizer = transformers.AutoTokenizer.from_pretrained(tiny)
    long = [(["kal"] * 300, [1] * 300)]
    assert len(encoder.predict(model, tokenizer, long)[0]) == 300


def test_seen_sentences_are_dropped_whatever_their_case():
    test = [(["KAL", "subah", "alarm", "lagao"], [1, 1, 0, 0]), (["naya"], [0])]
    assert without_seen(test, DATA) == [test[1]]
