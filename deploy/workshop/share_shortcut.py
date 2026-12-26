"""Generate a private Apple Share Sheet draft shortcut, then sign it on a Mac."""

import argparse
import plistlib
import subprocess
import tempfile
from pathlib import Path
from urllib.parse import urlsplit
from uuid import uuid4


def workflow(origin):
    parts = urlsplit(origin)
    if (
        parts.scheme not in ("http", "https")
        or not parts.hostname
        or parts.username is not None
        or parts.path not in ("", "/")
        or parts.query
        or parts.fragment
    ):
        raise ValueError("Supply the origin of Bambuddy")
    prefix = origin.rstrip("/") + "/#make="

    def action(identifier, **parameters):
        return {
            "WFWorkflowActionIdentifier": "is.workflow.actions." + identifier,
            "WFWorkflowActionParameters": {"UUID": str(uuid4()).upper(), **parameters},
        }

    def output(step, name):
        return {"Type": "ActionOutput", "OutputName": name, "OutputUUID": step["WFWorkflowActionParameters"]["UUID"]}

    def token(value):
        return {"WFSerializationType": "WFTextTokenAttachment", "Value": value}

    encode = action("urlencode", WFInput=token({"Type": "ExtensionInput"}), WFEncodeMode="Encode")
    url = action(
        "url",
        WFURLActionURL={
            "WFSerializationType": "WFTextTokenString",
            "Value": {
                "string": prefix + "\ufffc",
                "attachmentsByRange": {f"{{{len(prefix)}, 1}}": output(encode, "URL Encoded Text")},
            },
        },
    )
    return {
        "WFWorkflowName": "Make in Bambuddy",
        "WFWorkflowIcon": {"WFWorkflowIconStartColor": 463140863, "WFWorkflowIconGlyphNumber": 61440},
        "WFWorkflowTypes": ["ActionExtension"],
        "WFWorkflowInputContentItemClasses": ["WFURLContentItem", "WFStringContentItem", "WFSafariWebPageContentItem"],
        "WFWorkflowActions": [encode, url, action("openurl", WFInput=token(output(url, "URL")))],
        "WFWorkflowMinimumClientVersion": 900,
        "WFWorkflowMinimumClientVersionString": "900",
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("origin")
    parser.add_argument("destination", type=Path)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as tmp:
        source = Path(tmp) / "Make in Bambuddy.shortcut"
        source.write_bytes(plistlib.dumps(workflow(args.origin), fmt=plistlib.FMT_BINARY))
        subprocess.run(
            [
                "/usr/bin/shortcuts",
                "sign",
                "--mode",
                "anyone",
                "--input",
                str(source),
                "--output",
                str(args.destination),
            ],
            check=True,
        )
