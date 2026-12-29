"""A stand-in for an AI summary. No API key, no network and no randomness,
so the same notes always give the same text."""

import re


def first_sentence(text):
    sentence = re.split(r"(?<=[.!?])\s", text.strip(), maxsplit=1)[0]
    return sentence if len(sentence) <= 120 else sentence[:117].rstrip() + "..."


def count(number, word, plural=None):
    return f"{number} {word if number == 1 else plural or word + 's'}"


def summarize_notes(notes):
    if not notes:
        return "There are no notes to summarize yet."

    notes = sorted(notes, key=lambda note: (note["created_at"], note["id"]))
    first, last = notes[0], notes[-1]
    people = len({note["author"] for note in notes})
    rounds = len({note["round"] for note in notes})

    text = f"{count(len(notes), 'note')} from {count(people, 'person', 'people')} over {count(rounds, 'round')}."
    if len(notes) == 1:
        return f"{text} {first['author']} said: \"{first_sentence(first['body'])}\""
    return (
        f"{text} It started with {first['author']}: \"{first_sentence(first['body'])}\" "
        f"The latest is from {last['author']}: \"{first_sentence(last['body'])}\""
    )
