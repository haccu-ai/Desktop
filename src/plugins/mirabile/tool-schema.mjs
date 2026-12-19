import { imageChoices } from "./image-options.mjs";
const freeze = value => { if (value && typeof value === 'object') { for (const child of Object.values(value)) freeze(child); Object.freeze(value); } return value; };
export const specialistToolSchema = freeze({
  "type": "object",
  "additionalProperties": false,
  "required": [
    "action"
  ],
  "properties": {
    "action": {
      "enum": [
        "understand_image",
        "transcribe_audio",
        "generate_image"
      ]
    },
    "artifactId": {
      "type": "string",
      "pattern": "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$"
    },
    "text": {
      "type": "string",
      "minLength": 1,
      "maxLength": 65536
    },
    "aspectRatio": { enum: imageChoices.aspectRatio },
    "size": { enum: imageChoices.size },
    "artifactIds": {
      "type": "array",
      "items": {
        "type": "string",
        "pattern": "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$"
      },
      "uniqueItems": true,
      "maxItems": 16
    }
  },
  allOf: [{ if: { properties: { action: { enum: ["understand_image", "transcribe_audio"] } } }, then: { not: { anyOf: [{ required: ["aspectRatio"] }, { required: ["size"] }] } } }],
  "oneOf": [
    {
      "properties": {
        "action": {
          "const": "understand_image"
        }
      },
      "required": [
        "action",
        "artifactId",
        "text"
      ],
      "not": {
        "required": [
          "artifactIds"
        ]
      }
    },
    {
      "properties": {
        "action": {
          "const": "transcribe_audio"
        }
      },
      "required": [
        "action",
        "artifactId"
      ],
      "not": {
        "anyOf": [
          {
            "required": [
              "text"
            ]
          },
          {
            "required": [
              "artifactIds"
            ]
          }
        ]
      }
    },
    {
      "properties": {
        "action": {
          "const": "generate_image"
        }
      },
      "required": [
        "action",
        "text"
      ],
      "not": {
        "required": [
          "artifactId"
        ]
      }
    }
  ]
});
export const specialistToolDefinition = Object.freeze({name:"mira_specialist",title:"Use a specialist",description:"Understand an admitted image, transcribe admitted audio, or generate images using the configured specialist role.",parameters:specialistToolSchema});
