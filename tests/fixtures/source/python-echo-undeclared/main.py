import yaml


def main(input: dict) -> dict:
    return {"echo": input.get("text", "")}
