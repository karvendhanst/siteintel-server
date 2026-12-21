
import amqp from "amqplib";

let connection;
let channel;

const connectRabbitMQ = async () => {
  try {
    const rabbitmqUrl = process.env.RABBITMQ_URL;

    if (!rabbitmqUrl) {
      throw new Error("RABBITMQ_URL is missing in environment variables");
    }

    connection = await amqp.connect(rabbitmqUrl);

    channel = await connection.createChannel();

    console.log("RabbitMQ Connected Successfully");

    connection.on("error", (error) => {
      console.error("RabbitMQ Connection Error:", error.message);
    });

    connection.on("close", () => {
      console.log("RabbitMQ Connection Closed");
      connection = null;
      channel = null;
    });

    channel.on("error", (error) => {
      console.error("RabbitMQ Channel Error:", error.message);
    });

    return channel;

  } catch (error) {
    console.error("RabbitMQ Connection Failed:", error.message);
    throw error;
  }
};

export const getRabbitMQChannel = () => {
  if (!channel) {
    throw new Error("RabbitMQ channel is not connected");
  }

  return channel;
};

export const closeRabbitMQ = async () => {
  try {
    if (channel) {
      await channel.close();
      channel = null;
    }

    if (connection) {
      await connection.close();
      connection = null;
    }

    console.log("RabbitMQ Disconnected");
  } catch (error) {
    console.error("RabbitMQ Shutdown Error:", error.message);
  }
};

export default connectRabbitMQ;
