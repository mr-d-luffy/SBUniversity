import uuid
from datetime import datetime

from pydantic import BaseModel, ConfigDict, Field, field_validator


class StudentRewardCreate(BaseModel):
    course_id: uuid.UUID
    student_id: uuid.UUID
    points: int = Field(ge=1, le=1000)
    reason: str = Field(min_length=3, max_length=500)

    @field_validator("reason")
    @classmethod
    def clean_reason(cls, value: str) -> str:
        cleaned = value.strip()
        if len(cleaned) < 3:
            raise ValueError("reason must contain at least 3 non-whitespace characters")
        return cleaned


class StudentRewardResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    course_id: uuid.UUID
    student_id: uuid.UUID
    awarded_by: uuid.UUID | None
    points: int
    reason: str
    created_at: datetime
